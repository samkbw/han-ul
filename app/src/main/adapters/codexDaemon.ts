import { t } from '../../shared/i18n'
import { homedir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { accountEnv, resolveCli } from './process'
import type { Account } from './types'
import { log } from '../log'
import { DaemonCommandExit, startRestrictedDaemon, windowsDaemonNeedsRestrictedToken } from './windowsDaemonLaunch'
import { recoverStaleWindowsDaemonPids } from './windowsDaemonRecovery'

type DaemonConnection = { ready: true } | { ready: false; error?: string }

export interface DaemonRuntime {
  platform: string
  home: string
  /** 공식 `codex app-server daemon version`이 성공하면 실행 중. 소켓 파일은 재부팅 뒤에도 남아 판단에 쓰지 않는다 */
  running(acc: Account): Promise<boolean>
  run(bin: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs?: number): Promise<void>
  needsRestrictedToken(): boolean
  startRestricted(bin: string, args: string[], env: NodeJS.ProcessEnv): Promise<void>
  recoverStalePids(home: string): Promise<string[]>
}
const runtime: DaemonRuntime = {
  platform: process.platform, home: homedir(),
  running: acc => { const cli = resolveCli('codex', ['app-server', 'daemon', 'version'], accountEnv(acc)); return runtime.run(cli.executable, cli.args, cli.env).then(() => true, () => false) },
  run: (bin, args, env, timeoutMs = 10000) => new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-2000) })
    const timer = setTimeout(() => { child.kill(); reject(new Error('daemon launcher timed out')) }, timeoutMs)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('close', code => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else if (code === null) reject(new Error('Codex daemon command was interrupted'))
      else reject(new DaemonCommandExit(code, stderr.trim()))
    })
  }),
  needsRestrictedToken: windowsDaemonNeedsRestrictedToken,
  startRestricted: startRestrictedDaemon,
  recoverStalePids: recoverStaleWindowsDaemonPids
}
const starts = new WeakMap<DaemonRuntime, Promise<DaemonConnection>>()
export function usesSharedCodexDaemon(acc: Account, home = homedir()): boolean {
  return path.resolve(acc.home).toLowerCase() === path.join(home, '.codex').toLowerCase()
}
export function sharedCodexDaemon(acc: Account, rt = runtime): Promise<DaemonConnection> {
  if (!usesSharedCodexDaemon(acc, rt.home)) return Promise.resolve({ ready: false })
  const existing = starts.get(rt)
  if (existing) return existing
  const start = startDaemon(acc, rt).finally(() => { starts.delete(rt) })
  starts.set(rt, start)
  return start
}
async function startDaemon(acc: Account, rt: DaemonRuntime): Promise<DaemonConnection> {
  const started = Date.now()
  log.info('codex', 'shared daemon start')
  try {
    if (!(await rt.running(acc))) {
      log.info('codex', 'shared daemon not running; launching')
      const cli = resolveCli('codex', ['app-server', 'daemon', 'start'], accountEnv(acc))
      const windows = rt.platform === 'win32'
      const start = () => windows && rt.needsRestrictedToken()
        ? rt.startRestricted(cli.executable, cli.args, cli.env)
        : rt.run(cli.executable, cli.args, cli.env, 30000)
      try { await start() }
      catch (error) {
        if (!windows || !(error instanceof DaemonCommandExit)) throw error
        log.warn('codex', `official daemon start failed: ${error.message}`)
        const stale = await rt.recoverStalePids(acc.home).catch(recoveryError => {
          log.warn('codex', `stale daemon PID check failed: ${String(recoveryError)}`)
          return []
        })
        if (!stale.length) throw error
        log.info('codex', `removed confirmed stale daemon PID records: ${stale.join(', ')}; retrying once`)
        await start()
      }
      if (!(await rt.running(acc))) throw new Error(t('ai:daemonUnresponsive'))
    }
    log.info('codex', `shared daemon done duration=${Date.now() - started}ms`)
    return { ready: true }
  } catch (error) {
    log.warn('codex', `shared daemon unavailable duration=${Date.now() - started}ms: ${String(error)}`)
    const detail = error instanceof DaemonCommandExit ? t('ai:codexCode', { code: error.code }) : error instanceof Error ? error.message : String(error)
    return { ready: false, error: detail }
  }
}
