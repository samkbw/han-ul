// 프로젝트 폴더 감시의 규칙과 chokidar 실행부. 앱에서는 별도 프로세스(watcherProcess.ts)에서, 시험(Node)에서는 바로 돈다.
// node_modules·.git 제외. 단 각 저장소의 .git/HEAD·index·refs/** 는 'git 상태 바뀜' 신호로만 보낸다(파일 변경과 섞지 않음)
import { watch } from 'chokidar'
import type { Stats } from 'node:fs'
import path from 'node:path'
import type { FsChangeKind } from '../../shared/ipc-types'
import { repoScanIgnores, repoSearchDepth } from '../fs/gitOps'
import { ignoredByRules, ignoreRules } from './mentions'

const IGNORED = /(^|[\\/])(node_modules|\.git)([\\/]|$)/
const KINDS: FsChangeKind[] = ['add', 'change', 'unlink', 'addDir', 'unlinkDir']
const toRel = (root: string, full: string) => path.relative(root, full).split(path.sep).join('/')

function repoDirectoryParts(parts: string[]): boolean {
  return parts.length <= repoSearchDepth && !parts.some(repoScanIgnores)
}

export function repoDirectory(rel: string): boolean {
  return repoDirectoryParts(rel ? rel.split(/[\\/]/) : [])
}

/** 상대 경로가 저장소의 .git 안이면 { repo, inner } (inner = .git 안 경로, .git 자체는 '') */
export function gitPart(rel: string): { repo: string; inner: string } | null {
  const parts = rel.split(/[\\/]/)
  const at = parts.indexOf('.git')
  if (at < 0) return null
  const prefix = parts.slice(0, at)
  if (!repoDirectoryParts(prefix)) return null
  return { repo: prefix.join('/') || '.', inner: parts.slice(at + 1).join('/') }
}

/** 저장소 구성과 HEAD·index·refs 변경을 감시한다. */
export function gitWatched(inner: string): boolean {
  if (inner === '' || inner === 'HEAD' || inner === 'index' || inner === 'refs' || inner === 'objects' || inner === 'commondir') return true
  return inner.startsWith('refs/') && !inner.endsWith('.lock')
}

function ignoredPath(rel: string): boolean {
  if (!IGNORED.test(rel)) return false
  const g = gitPart(rel)
  return !g || !gitWatched(g.inner)
}

export type WatchSignal =
  | { type: 'fs'; kind: FsChangeKind; relPath: string; gitIgnored?: boolean }
  | { type: 'git'; repo: string; detail: string; repositoriesChanged?: true }
  | { type: 'ready'; ms: number }
  | { type: 'error'; message: string }

/** 감시를 요청한 시각. 파일 시각이 더 잘게 나뉘므로 밀리초를 올린다 */
export const watchTime = () => Date.now() + 1

/** root를 감시해 신호를 보낸다. 준비하는 동안 바뀐 것도 since(요청 시각)와 파일 시각을 견줘 보낸다. 돌려준 함수로 멈춘다 */
export function startWatch(root: string, send: (signal: WatchSignal) => void, since = watchTime()): () => Promise<void> {
  const t0 = performance.now()
  const rules = new Map<string, ReturnType<typeof ignoreRules>>()
  const rulesFor = (parent: string) => {
    let cached = rules.get(parent)
    if (!cached) {
      cached = ignoreRules(path.join(root, parent), parent)
      rules.set(parent, cached)
    }
    return cached
  }
  const gitIgnored = async (relPath: string) => {
    const entries = relPath.split('/')
    const parents = entries.map((_, i) => entries.slice(0, i).join('/'))
    const localRules = await Promise.all(parents.map(rulesFor))
    const inherited = []
    for (let i = 0; i < entries.length; i++) {
      inherited.push(...localRules[i])
      const rel = parents[i] ? `${parents[i]}/${entries[i]}` : entries[i]
      if (ignoredByRules(rel, i < entries.length - 1, inherited)) return true
    }
    return false
  }
  let open = true
  let ready = false
  let fileEvents = Promise.resolve()
  const watcher = watch(root, {
    ignored: (p: string) => ignoredPath(toRel(root, p)),
    awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 }
  })
  for (const type of KINDS) {
    watcher.on(type, (full: string, stats?: Stats) => {
      let kind = type
      if (!ready && stats && (kind === 'add' || kind === 'addDir') && stats.birthtimeMs < since) {
        if (kind === 'addDir' || stats.ctimeMs < since) return
        kind = 'change'
      }
      const relPath = toRel(root, full)
      const g = IGNORED.test(relPath) ? gitPart(relPath) : null
      if (!g) {
        if (kind === 'unlinkDir') rules.clear()
        if (path.posix.basename(relPath) === '.gitignore') {
          const parent = path.posix.dirname(relPath)
          rules.delete(parent === '.' ? '' : parent)
        }
        const ignored = kind === 'addDir' || kind === 'unlinkDir' ? undefined : gitIgnored(relPath)
        fileEvents = fileEvents.then(async () => {
          const skip = await ignored
          if (open) send({ type: 'fs', kind, relPath, ...(skip ? { gitIgnored: true } : {}) })
        }).catch(e => {
          if (open) send({ type: 'error', message: e instanceof Error ? e.message : String(e) })
        })
        return
      }
      const dirEvent = kind === 'addDir' || kind === 'unlinkDir'
      const repositoriesChanged = g.inner === '' || g.inner === 'commondir' ||
        (g.inner === 'HEAD' && (kind === 'add' || kind === 'unlink')) ||
        ((g.inner === 'refs' || g.inner === 'objects') && dirEvent)
      if (dirEvent && !repositoriesChanged) return
      send({ type: 'git', repo: g.repo, detail: `${g.inner || '.git'} ${kind}`, ...(repositoriesChanged ? { repositoriesChanged: true } : {}) })
    })
  }
  watcher.on('error', e => send({ type: 'error', message: e instanceof Error ? e.message : String(e) }))
  watcher.on('ready', () => { ready = true; send({ type: 'ready', ms: Math.round(performance.now() - t0) }) })
  return () => { open = false; return watcher.close() }
}
