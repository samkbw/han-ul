// 터미널 프로세스(가상 콘솔, node-pty). 창은 Windows ConPTY가 숨겨서 만든다(콘솔 창이 뜨지 않음).
// 닫기·앱 종료 때 프로세스 트리를 모두 끝낸다.
import { t } from '../../shared/i18n'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import koffi from 'koffi'
import type { TerminalEvent } from '../../shared/ipc-types'
import { errMsg, log } from '../log'

export interface PtyLike {
  pid: number
  cleanupPids?: number[]
  onData(cb: (data: string) => void): unknown
  onExit(cb: (e: { exitCode: number }) => void): unknown
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(): void
}
export type PtyFactory = (file: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; cols: number; rows: number }) => PtyLike

/** node-pty는 필요할 때 읽는다(시험에서는 가짜를 쓴다) */
export const nodePty: PtyFactory = (file, args, opts) => {
  const pty = createRequire(__filename)('node-pty') as typeof import('node-pty')
  const before = new Set(processes().map(p => p.pid))
  const terminal = pty.spawn(file, args, { name: 'xterm-256color', cwd: opts.cwd, env: opts.env as Record<string, string>, cols: opts.cols, rows: opts.rows, useConpty: true, useConptyDll: true })
  // OpenConsole is a child of the app, not of the shell; retain only this spawn's hosts.
  return Object.assign(terminal, { cleanupPids: processes().filter(p => !before.has(p.pid) && p.parent === process.pid && /^(OpenConsole|conhost)\.exe$/i.test(p.name)).map(p => p.pid) })
}

/** owner: 이 터미널을 연 창(출력은 그 창으로, 창을 닫으면 같이 닫는다) */
export interface OpenTerminal { file: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; label: string; cols?: number; rows?: number; onExit?: () => void; owner?: number }
type Entry = { pty: PtyLike; label: string; pids: Set<number>; exitCode?: number; stopRequested?: true; onClose?: () => void; owner?: number }

export class Terminals {
  private list = new Map<string, Entry>()
  private closing = new Map<string, Promise<void>>()
  constructor(private send: (event: TerminalEvent, owner?: number) => void, private factory: PtyFactory = nodePty,
    private killTree: (pid: number) => Promise<void> = taskkill, private alive: (pid: number) => boolean = processAlive) {}
  open(opts: OpenTerminal): string {
    const id = randomUUID(), started = Date.now()
    const pty = this.factory(opts.file, opts.args, { cwd: opts.cwd, env: opts.env, cols: opts.cols ?? 100, rows: opts.rows ?? 30 })
    log.info('terminal', `${opts.label} start ${id} pid=${pty.pid} cwd=${opts.cwd} window=${opts.owner ?? '-'}`)
    const entry: Entry = { pty, label: opts.label, pids: new Set([pty.pid, ...(pty.cleanupPids ?? [])]), onClose: opts.onExit, owner: opts.owner }
    this.list.set(id, entry)
    pty.onData(data => {
      this.send({ terminalId: id, data }, entry.owner)
    })
    pty.onExit(({ exitCode }) => {
      entry.exitCode = exitCode
      log.info('terminal', `${opts.label} exit ${id} code=${exitCode} ${Date.now() - started}ms`)
      if (this.list.has(id)) void this.close(id).catch(e => log.error('terminal', `close ${id}: ${errMsg(e)}`))
    })
    return id
  }
  has(id: string): boolean { return this.list.has(id) }
  /** 닫힌 터미널로 늦게 온 입력(닫기 직후 키·크기 신호)은 조용히 버린다. */
  write(id: string, data: string): void { if (typeof data === 'string') this.list.get(id)?.pty.write(data) }
  resize(id: string, cols: number, rows: number): void {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1) return
    this.list.get(id)?.pty.resize(Math.min(cols, 1000), Math.min(rows, 500))
  }
  /** 셸은 즉시 닫고, 공유 세션을 쓰는 CLI는 프로세스 정리가 끝날 때까지 기다린다. */
  async close(id: string, stopped = false): Promise<void> {
    const entry = this.list.get(id)
    if (!entry) return this.closing.get(id)
    const started = Date.now()
    if (stopped && entry.exitCode === undefined) entry.stopRequested = true
    this.list.delete(id)
    const { pids } = entry
    log.info('terminal', `${entry.label} close ${id} pid=${entry.pty.pid}`)
    const snapshot = entry.pty.cleanupPids ? processesAsync() : Promise.resolve([])
    const cleanup = (async () => {
      const [, processes] = await Promise.all([
        new Promise(resolve => setTimeout(resolve, 1500)),
        snapshot
      ])
      let count: number
      do {
        count = pids.size
        for (const p of processes) if (pids.has(p.parent)) pids.add(p.pid)
      } while (count !== pids.size)
      const remaining = [...pids].filter(pid => this.alive(pid))
      if (remaining.length) {
        log.warn('terminal', `${entry.label} force cleanup ${id} pids=${remaining.join(',')}`)
        await Promise.all(remaining.map(pid => this.killTree(pid).catch(e => log.warn('terminal', `kill tree: ${errMsg(e)}`))))
      }
      const survivors = [...pids].filter(pid => this.alive(pid))
      if (survivors.length) throw new Error(`Processes still alive: ${survivors.join(',')}`)
      log.info('terminal', `${entry.label} closed ${id} ${Date.now() - started}ms`)
    })().catch(e => {
      log.error('terminal', `cleanup ${id}: ${errMsg(e)}`)
      if (entry.stopRequested) {
        this.list.set(id, entry)
        throw new Error(t('main:taskStopFailed'))
      }
    }).then(() => {
      try { entry.onClose?.() } catch (e) { log.error('terminal', `onClose: ${errMsg(e)}`) }
      try { this.send({ terminalId: id, exit: entry.exitCode ?? 0, ...(entry.stopRequested ? { stopped: true as const } : {}) }, entry.owner) }
      catch (e) { log.error('terminal', `exit notification ${id}: ${errMsg(e)}`) }
    }).finally(() => {
      this.closing.delete(id)
    })
    this.closing.set(id, cleanup)
    if (entry.exitCode === undefined) try { entry.pty.kill() } catch (e) { log.warn('terminal', `pty kill: ${errMsg(e)}`) }
    if (entry.onClose || entry.stopRequested) await cleanup
  }
  /** 창 하나를 닫거나 다시 읽을 때: 그 창의 터미널만 닫는다 */
  async closeOwned(owner: number): Promise<void> {
    const ids = [...this.list].filter(([, e]) => e.owner === owner).map(([id]) => id)
    if (ids.length) log.info('terminal', `close ${ids.length} for window ${owner}`)
    await Promise.allSettled(ids.map(id => this.close(id)))
  }
  async closeAll(): Promise<void> {
    const ids = [...this.list.keys()]
    if (ids.length) log.info('terminal', `close all ${ids.length}`)
    await Promise.allSettled([...ids.map(id => this.close(id)), ...this.closing.values()])
  }
}

function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

type ProcessInfo = { pid: number; parent: number; name: string }
let snapshotProcesses: (() => ProcessInfo[]) | undefined
let processesAsync: () => Promise<ProcessInfo[]> = async () => []
function processes(): ProcessInfo[] {
  if (process.platform !== 'win32') return []
  if (!snapshotProcesses) {
    const kernel = koffi.load('kernel32.dll')
    const entryType = koffi.struct('HanulTerminalProcessEntry', {
      size: 'uint32', usage: 'uint32', pid: 'uint32', heap: 'uintptr_t', module: 'uint32', threads: 'uint32',
      parent: 'uint32', priority: 'int32', flags: 'uint32', name: koffi.array('uint16', 260)
    })
    const snapshot = kernel.func('void * __stdcall CreateToolhelp32Snapshot(uint32, uint32)')
    const first = kernel.func('bool __stdcall Process32FirstW(void *, void *)')
    const next = kernel.func('bool __stdcall Process32NextW(void *, void *)')
    const close = kernel.func('bool __stdcall CloseHandle(void *)')
    const read = (handle: unknown): ProcessInfo[] => {
      const buffer = Buffer.alloc(koffi.sizeof(entryType)), result: ProcessInfo[] = []
      buffer.writeUInt32LE(buffer.length)
      try {
        for (let ok = first(handle, buffer); ok; ok = next(handle, buffer)) {
          const entry = koffi.decode(buffer, entryType) as { pid: number; parent: number; name: number[] }
          result.push({ pid: entry.pid, parent: entry.parent, name: String.fromCharCode(...entry.name).split('\0')[0] })
        }
      } finally { close(handle) }
      return result
    }
    snapshotProcesses = () => read(snapshot(2, 0))
    processesAsync = () => new Promise((resolve, reject) => snapshot.async(2, 0, (error: Error | null, handle: unknown) => {
      if (error) { reject(error); return }
      try { resolve(read(handle)) } catch (e) { reject(e) }
    }))
  }
  return snapshotProcesses()
}

function taskkill(pid: number): Promise<void> {
  if (process.platform !== 'win32' || !pid) return Promise.resolve()
  return new Promise(resolve => {
    const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
    killer.once('exit', () => resolve()); killer.once('error', () => resolve())
  })
}
