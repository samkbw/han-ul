import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { homedir } from 'node:os'
import path from 'node:path'
export { resolveCli, nativeBinary } from '../spawnThreads/resolve'
import { createInterface } from 'node:readline'
import { AsyncResource } from 'node:async_hooks'
import { turnTiming } from './timing'
import { log } from '../log'
import type { Account, AiEvent, UsageBlock } from './types'
import { spawnInThread } from '../spawnThreads/client'
import { RelayChild } from '../spawnThreads/relay'

/** env: 이 실행에만 더할 환경 변수(공식 SDK가 옵션을 넘기는 방법과 같게) */
export type SpawnCli = (bin: string, args: string[], acc?: Account, cwd?: string, env?: NodeJS.ProcessEnv) => ChildProcessWithoutNullStreams
const children = new Map<ChildProcessWithoutNullStreams, () => void | Promise<void>>()

export function onChildShutdown(child: ChildProcessWithoutNullStreams, shutdown: () => Promise<void>): void {
  if (children.has(child)) children.set(child, shutdown)
}

/** 그 계정의 설정 폴더를 쓰는 환경 변수(기본 계정은 변수를 지워 원래 폴더를 쓴다) */
export function accountEnv(acc: Account | undefined, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base }
  if (acc) {
    const key = acc.provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'
    if (path.resolve(acc.home).toLowerCase() === path.join(homedir(), `.${acc.provider}`).toLowerCase()) delete env[key]
    else env[key] = acc.home
  }
  return env
}

export const spawnCli: SpawnCli = (bin, args, acc, cwd, extraEnv) => {
  const start = Date.now()
  log.info('adapter', `${bin} spawn start command=${args[0] ?? ''}`)
  const base = { ...accountEnv(acc), ...extraEnv }
  if (bin === 'git') base.GIT_TERMINAL_PROMPT = '0'
  const child = spawnInThread({ bin, args, env: base, cwd }).asChild()
  const timing = turnTiming.getStore()
  child.once('spawn', () => { if (args.includes('app-server') || args.includes('--input-format=stream-json')) timing?.mark('process-spawned') })
  children.set(child, () => { child.stdin.end() })
  child.once('exit', (code) => { children.delete(child); log.info('adapter', `${bin} exit code=${code} duration=${Date.now() - start}ms`) })
  child.once('error', e => { children.delete(child); log.warn('adapter', `${bin} spawn error duration=${Date.now() - start}ms: ${e.message}`) })
  child.stdin.on('error', e => log.warn('adapter', `stdin: ${e.message}`))
  child.stderr.on('data', d => log.debug('adapter', String(d).trim()))
  return child
}

export async function killChild(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child instanceof RelayChild) { child.kill(); await child.terminated; return }
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32' && child.pid) {
    await new Promise<void>(resolve => {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
      killer.once('exit', () => resolve())
      killer.once('error', () => { child.kill(); resolve() })
    })
  } else child.kill()
}
/** 앱 종료: 모든 CLI가 함께 정리를 시작하고, 남은 프로세스를 끝낸 뒤 정리 작업을 합류시킨다. */
export async function endChildren(ms = 3000): Promise<void> {
  const until = Date.now() + ms
  const stopping = Promise.allSettled([...children.values()].map(async shutdown => shutdown()))
  while (children.size && Date.now() < until) await new Promise(ok => setTimeout(ok, 50))
  log.info('adapter', `children left after end: ${children.size}`)
  await closeChildren()
  for (const result of await stopping) if (result.status === 'rejected') log.error('adapter', `shutdown: ${String(result.reason)}`)
}
export async function closeChildren(): Promise<void> { await Promise.all([...children.keys()].map(killChild)) }

/** Claude 공식 CLI 로그인(`claude auth login`)을 보이는 창에서 실행한다. 실패하면 오류를 읽을 수 있게 창을 닫지 않고 기다린다 */
export async function visibleLogin(acc: Account): Promise<void> {
  const start = Date.now()
  log.info('adapter', `login window start ${acc.provider} ${acc.id}`)
  const literal = (value: string) => `'${value.replace(/'/g, "''")}'`
  const key = acc.provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'
  const setHome = path.resolve(acc.home).toLowerCase() === path.join(homedir(), `.${acc.provider}`).toLowerCase()
    ? `Remove-Item Env:${key} -ErrorAction SilentlyContinue` : `$env:${key}=${literal(acc.home)}`
  const script = `${setHome}; & ${acc.provider} ${acc.provider === 'claude' ? 'auth login' : 'login'}; $code = $LASTEXITCODE; if ($code -ne 0) { Write-Host ''; Write-Host "로그인 실패(종료 코드 $code). 위 오류를 확인한 뒤 Enter를 누르면 창이 닫힙니다."; [void][Console]::ReadLine() }; exit $code`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const launcher = `Start-Process powershell.exe -Wait -PassThru -ArgumentList @('-NoProfile','-EncodedCommand','${encoded}') | ForEach-Object { exit $_.ExitCode }`
  await new Promise<void>((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', launcher], { windowsHide: true })
    children.set(child as ChildProcessWithoutNullStreams, () => { child.stdin?.end() })
    child.once('error', reject)
    child.once('exit', code => { children.delete(child as ChildProcessWithoutNullStreams); log.info('adapter', `login window ${acc.provider} ${acc.id} exit code=${code} duration=${Date.now() - start}ms`); code === 0 ? resolve() : reject(new Error('로그인을 마치지 못했습니다. 다시 시도해 주세요.')) })
  })
}

export async function command(spawnFn: SpawnCli, bin: string, args: string[], acc?: Account, timeoutMs = 30000): Promise<string> {
  const child = spawnFn(bin, args, acc)
  let output = ''
  child.stdout.on('data', d => { output += d })
  child.stderr.on('data', d => { output += d })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { void killChild(child); reject(new Error(`${bin} timed out`)) }, timeoutMs)
    child.once('error', e => { clearTimeout(timer); reject(e) })
    child.once('close', code => { clearTimeout(timer); code === 0 ? resolve(output.trim()) : reject(new Error(output.trim() || `${bin}: ${code}`)) })
  })
}

export class EventQueue {
  private events: AiEvent[] = []
  private wake?: () => void
  private ended = false
  push(event: AiEvent): void { if (event.t === 'text') turnTiming.getStore()?.mark('first-text'); this.events.push(event); this.wake?.() }
  end(): void { this.ended = true; this.wake?.() }
  async *read(): AsyncIterable<AiEvent> {
    while (!this.ended || this.events.length) {
      if (!this.events.length) { await new Promise<void>(r => { this.wake = r }); continue }
      yield this.events.shift()!
    }
  }
}

export function lines(child: ChildProcessWithoutNullStreams, receive: (message: any) => void): void {
  createInterface({ input: child.stdout }).on('line', AsyncResource.bind((line: string) => {
    try { turnTiming.getStore()?.mark('first-event'); receive(JSON.parse(line)) } catch (e) { log.warn('adapter', `invalid message: ${String(e)}`) }
  }))
}
export function aiError(message: string, blocked?: UsageBlock): AiEvent & { t: 'error' } {
  const code = blocked ? 'limit' : /not.logged.in|unauthorized|authentication|login|token_revoked|token[^.]{0,60}(revoked|invalidated)/i.test(message) ? 'not_logged_in'
    : /rate.limit|usage.limit|quota/i.test(message) ? 'limit' : /model/i.test(message) ? 'model' : 'process'
  return { t: 'error', code, message, ...(blocked ? { blocked } : {}) }
}
export function write(child: ChildProcessWithoutNullStreams, message: unknown): void {
  if (!child.stdin.destroyed) child.stdin.write(JSON.stringify(message) + '\n')
}
