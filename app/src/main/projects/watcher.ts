// 창마다 선택한 프로젝트 폴더 하나의 변경 감시. key = 창. 규칙과 실행부는 watchCore.ts.
// 앱에서는 감시 전용 프로세스(watcherProcess.ts, Electron utilityProcess)에서 돌린다: 메인 프로세스의 fs가 .asar를 잡아 지울 수 없게 되는 것을 막는다.
// 시험(Node, Electron 아님)에서는 같은 실행부를 바로 돌린다.
import path from 'node:path'
import type { FsChangeEvent, GitChangeEvent } from '../../shared/ipc-types'
import { forgetGitRepositories, invalidateGitRepositories } from '../fs/gitOps'
import { errMsg, log } from '../log'
import { repoDirectory, startWatch, watchTime, type WatchSignal } from './watchCore'
export { gitPart, gitWatched } from './watchCore'

type Entry = { projectId: string; root: string; emit: (e: FsChangeEvent) => void; emitGit: (e: GitChangeEvent) => void; stopLocal?: () => Promise<void> }
const current = new Map<string, Entry>()
let queue: Promise<void> = Promise.resolve()

// ── 감시 전용 프로세스 ──
type Child = { postMessage(message: unknown): void; kill(): boolean; on(event: string, listener: (...args: any[]) => void): unknown }
let child: Child | null = null
let stopping = false
const pendingStops = new Map<string, () => void>()
const inElectron = !!process.versions.electron && process.type === 'browser'

function receive(key: string, signal: WatchSignal | { type: 'stopped' }): void {
  if (signal.type === 'stopped') { pendingStops.get(key)?.(); pendingStops.delete(key); return }
  const entry = current.get(key)
  if (!entry) return
  if (signal.type === 'fs') {
    if ((signal.kind === 'addDir' || signal.kind === 'unlinkDir') && repoDirectory(signal.relPath)) invalidateGitRepositories(entry.root)
    const { type, ...event } = signal
    entry.emit({ projectId: entry.projectId, ...event })
  }
  else if (signal.type === 'git') {
    if (signal.repositoriesChanged) invalidateGitRepositories(entry.root)
    log.debug('watch', `git changed ${signal.repo} (${signal.detail})`)
    entry.emitGit({ projectId: entry.projectId, repo: signal.repo })
  }
  else if (signal.type === 'ready') log.info('watch', `ready ${entry.root} ${signal.ms}ms`)
  else log.error('watch', `${entry.root}: ${signal.message}`)
}

function process_(): Child {
  if (child) return child
  const { utilityProcess } = require('electron') as typeof import('electron')
  const t0 = performance.now()
  const forked = utilityProcess.fork(path.join(__dirname, 'project-watcher.js'), [], { serviceName: 'Han-ul project watcher' })
  forked.on('spawn', () => log.info('watch', `process start pid=${forked.pid} ${Math.round(performance.now() - t0)}ms`))
  forked.on('message', (message: { key: string; signal: WatchSignal | { type: 'stopped' } }) => receive(message.key, message.signal))
  forked.on('exit', (code: number) => {
    if (child === forked) child = null
    for (const resolve of pendingStops.values()) resolve()
    pendingStops.clear()
    if (stopping) { log.info('watch', `process exit code=${code}`); return }
    // 예기치 않게 끝나면 다시 띄워 지금 감시 중인 폴더를 이어 감시한다
    const since = watchTime()
    log.error('watch', `process exit code=${code}, restarting for ${current.size} window(s)`)
    setTimeout(() => {
      if (!stopping) for (const [key, entry] of current) {
        invalidateGitRepositories(entry.root)
        process_().postMessage({ type: 'start', key, root: entry.root, since })
      }
    }, 1000)
  })
  child = forked
  return forked
}

/** 호출이 겹쳐도 감시기가 둘 생기지 않게 차례로 처리한다 */
export function watchProject(
  projectId: string | null,
  root: string | null,
  emit: (e: FsChangeEvent) => void,
  key = 'main',
  emitGit: (e: GitChangeEvent) => void = () => {}
): Promise<void> {
  const since = watchTime()
  const run = queue.then(() => switchWatch(projectId, root, emit, key, emitGit, since))
  queue = run.catch(() => undefined)
  return run
}

async function switchWatch(projectId: string | null, root: string | null, emit: (e: FsChangeEvent) => void, key: string, emitGit: (e: GitChangeEvent) => void, since: number): Promise<void> {
  const before = current.get(key)
  if (before?.projectId === projectId && before.root === root) return
  await stopOne(key)
  if (!projectId || !root) return
  const entry: Entry = { projectId, root, emit, emitGit }
  current.set(key, entry)
  stopping = false
  if (inElectron) process_().postMessage({ type: 'start', key, root, since })
  else entry.stopLocal = startWatch(root, signal => receive(key, signal), since)
  log.info('watch', `start ${root} (${key})`)
}

async function stopOne(key: string): Promise<void> {
  const entry = current.get(key)
  if (!entry) return
  current.delete(key)
  if (![...current.values()].some(other => other.root === entry.root)) forgetGitRepositories(entry.root)
  if (entry.stopLocal) await entry.stopLocal()
  else if (child) {
    const c = child
    await new Promise<void>(resolve => { pendingStops.set(key, resolve); c.postMessage({ type: 'stop', key }) })
  }
  log.info('watch', `stop project ${entry.projectId} (${key})`)
}

/** key 없으면 모두(앱 종료: 감시 프로세스도 끝낸다) */
export async function stopWatch(key?: string): Promise<void> {
  if (key !== undefined) { const run = queue.then(() => stopOne(key)); queue = run.catch(() => undefined); return run }
  stopping = true
  await Promise.all([...current.keys()].map(stopOne))
  try { child?.kill() } catch (e) { log.warn('watch', `process kill: ${errMsg(e)}`) }
  child = null
}
