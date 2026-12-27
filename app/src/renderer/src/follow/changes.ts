import { t } from '../../../shared/i18n'
import type { Api, FsChangeKind, GitDiffRequest, GitDiffResult } from '../../../shared/ipc-types'
import type { editor } from 'monaco-editor'

export const FOLLOW_DWELL_MS = 2000
export const FOLLOW_TURN_SETTLE_MS = 350
export const FOLLOW_DIFF_KEY = '따라 보기'
export const isFollowDiffTab = (tab: { kind: string; key: string }) => (tab.kind === 'diff' || tab.kind === 'activity') && tab.key === FOLLOW_DIFF_KEY
export const pinnedFollowDiffKey = (path: string) => `AI 작업:${path}`
export type PinnedFollowDiff = GitDiffResult & { type: 'follow-file'; path: string; label: string }
export function followFileComparison({ path, label, original, modified }: Omit<PinnedFollowDiff, 'type'>): PinnedFollowDiff {
  return { type: 'follow-file', path, label, original, modified }
}

const ignoredDirectories = new Set([
  '.git', 'node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', '.venv', 'venv',
  '.next', '.cache', '.idea', '.yarn', '__pycache__', 'logs', 'target', '.turbo', '.nuxt', '.svelte-kit'
])

export type ChangedFile = { path: string; kind: 'add' | 'change' | 'unlink'; count: number }

export function trackedChange(path: string, kind: FsChangeKind, gitIgnored = false): kind is ChangedFile['kind'] {
  return !gitIgnored && kind !== 'addDir' && kind !== 'unlinkDir' && !/\.log(?:\.|$)/i.test(path.split(/[\\/]/).at(-1) ?? '') &&
    !path.toLowerCase().split(/[\\/]/).some(part => ignoredDirectories.has(part))
}

export function codeFile(path: string): boolean {
  return /(?:^|\/)(?:Dockerfile|Makefile|\.env(?:\.[^/]+)?)$/i.test(path) ||
    /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?|css|scss|sass|less|jsonc?|ya?ml|toml|ini|xml|sql|graphql|gql|py|pyi|rb|php|pl|lua|go|rs|java|kt|kts|cs|fsx?|vb|c|cc|cpp|cxx|h|hpp|swift|dart|scala|sh|bash|zsh|ps1|bat|cmd|tf|hcl|r|exs?|erl|hs)$/i.test(path)
}

/** 변경 순서대로 저장하고 같은 파일의 마지막 종류와 총 횟수를 남긴다. */
export function recordChange(files: Map<string, ChangedFile>, path: string, kind: FsChangeKind): void {
  if (!trackedChange(path, kind)) return
  const count = (files.get(path)?.count ?? 0) + 1
  files.delete(path)
  files.set(path, { path, kind, count })
}

export function latestFile(files: Map<string, ChangedFile>): ChangedFile | undefined {
  // 삭제 이벤트가 앞서 대기 중인 같은 파일의 열기를 취소할 수 있다.
  return [...files.values()].reverse().find(file => file.kind !== 'unlink' && codeFile(file.path))
}

export async function readTurnGitStatus(invoke: Api['invoke'], projectId: string) {
  const repos = await invoke('git.repositories', projectId)
  const statuses = await Promise.allSettled(repos.map(repo => invoke('git.repoStatus', projectId, repo)))
  return new Map(repos.map((repo, index) => {
    const result = statuses[index]
    if (result.status === 'rejected') console.info('[따라보기] 작업 시작 Git 상태 읽기 오류', repo, result.reason)
    return [repo, result.status === 'fulfilled' ? new Set([
      ...result.value.marks.map(([path]) => path),
      ...(result.value.renames ?? []).map(([, source]) => source)
    ]) : undefined] as const
  }))
}

export type TurnBasis = {
  editor: Map<string, string>
  beforeStatus: Set<string>
  git?: Awaited<ReturnType<typeof readTurnGitStatus>>
}

export async function readTurnComparison(invoke: Api['invoke'], projectId: string, file: ChangedFile, basis: TurnBasis,
  options: { previous?: string; knownOnly?: boolean } = {}) {
  const editor = basis.editor.get(file.path)
  if (editor !== undefined || options.previous !== undefined) {
    const label = editor !== undefined ? 'taskStart' : 'previous'
    const diff = await readFollowDiff(invoke, projectId, file, editor ?? options.previous)
    return diff && { ...diff, label }
  }
  const git = basis.beforeStatus.has(file.path) ? undefined : basis.git
  if (options.knownOnly && !git?.size) return null
  const request = git?.size ? await invoke('git.diffFile', projectId, file.path) : undefined
  const dirty = request && git?.get(request.repo)
  const known = !!(request && dirty && !dirty.has(request.path))
  if (options.knownOnly && !known) return null
  const target = known && file.kind === 'add' ? { ...file, kind: 'change' as const } : file
  const diff = await readFollowDiff(invoke, projectId, target, undefined, request)
  const label = known ? 'taskStart' : 'git'
  return diff && { ...diff, label }
}

export async function readFollowDiff(invoke: Api['invoke'], projectId: string, file: ChangedFile, before?: string, gitRequest?: GitDiffRequest | null): Promise<GitDiffResult | null> {
  const original = before ?? (file.kind === 'add' ? '' : undefined)
  try {
    const [working, request] = await Promise.all([
      file.kind === 'unlink' ? undefined : invoke('fs.read', projectId, file.path),
      original === undefined ? gitRequest === undefined ? invoke('git.diffFile', projectId, file.path) : gitRequest : undefined
    ])
    if (original !== undefined) return { original, modified: working?.text ?? '' }
    if (!request) throw new Error(t('workspace:noDiffRepository'))
    const diff = await invoke('git.diff', projectId, request)
    return { original: diff.original, modified: working?.text ?? '' }
  } catch (e) {
    // IPC는 Node 파일 오류를 메시지로 전달한다.
    if (file.kind !== 'unlink' && e instanceof Error && /^(?:ENOENT|ENOTDIR):/.test(e.message)) return null
    throw e
  }
}

export function followDelay(current: { path: string; since: number } | undefined, next: string, now: number): number {
  return current && current.path !== next ? Math.max(0, FOLLOW_DWELL_MS - (now - current.since)) : 0
}

export function firstChangedLine(change: Pick<editor.ILineChange, 'modifiedStartLineNumber' | 'modifiedEndLineNumber'>, lineCount: number): number {
  const line = change.modifiedStartLineNumber + (change.modifiedEndLineNumber ? 0 : 1)
  return Math.min(lineCount, Math.max(1, line))
}

export function releaseDiffModels(diff: Pick<editor.IDiffEditor, 'getModel' | 'setModel'>): void {
  const models = diff.getModel()
  if (!models) return
  diff.setModel(null)
  models.original.dispose()
  models.modified.dispose()
}

export function createDiffEditorCache<T extends { dispose(): void }>() {
  // Monaco 0.57의 전역 hover가 마지막으로 생성된 편집기의 서비스를 참조한다.
  // 마지막 diff는 닫아도 한 개만 비워서 보관하고 다음 비교에서 재사용한다.
  let latest: { editor: T; idle: boolean } | undefined
  return {
    acquire(create: () => T): T {
      if (latest?.idle) {
        latest.idle = false
        return latest.editor
      }
      const editor = create()
      latest = { editor, idle: false }
      return editor
    },
    release(editor: T): void {
      if (latest?.editor === editor) latest.idle = true
      else editor.dispose()
    }
  }
}
