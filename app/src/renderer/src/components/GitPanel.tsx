import { t } from '../../../shared/i18n'
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import { gitDiffLabel, type GitDiffRequest, type GitFileAction, type GitOperation, type GitStatusResult } from '../../../shared/ipc-types'
import { api, baseName, errText, parentOf } from '../api'
import { duplicateNames, gitSections, gitStatusUpdates, type GitEntry } from '../gitColor'
import type { Tab } from '../workspace/types'
import { FollowGit, turnListRequests, type FollowGitLink } from '../follow/gitLink'
import './gitPanel.css'

export type OpenGitDiff = (tab: Pick<Tab, 'kind' | 'key' | 'title' | 'state'>) => void

type Props = {
  projectId?: string
  onClone: () => void
  onOpenFile?: (path: string, preview?: boolean) => void
  onOpenDiff?: OpenGitDiff
  onCount: (count: number | undefined) => void
  onChanged?: () => void
  /** Git 탭이 화면에 보이는지(보일 때만 줄 수를 센다) */
  visible?: boolean
  /** 가운데에서 보고 있는 파일(프로젝트 기준 경로). Git 목록에서 같은 파일을 선택 표시한다(VS Code scm.autoReveal과 같은 역할) */
  activePath?: string | null
}

// 가운데에서 보고 있는 파일(프로젝트 기준 경로)과 목록 경로를 맞춰 보는 값
const ActiveFile = createContext<{ path: string | null; repo: string }>({ path: null, repo: '.' })

type GitView = 'list' | 'ai'
type GitLines = { staged: Record<string, [number, number]>; changes: Record<string, [number, number]> }
const VIEW_KEY = 'hanul.git.view'
const readView = (): GitView => { try { return ['task', 'ai'].includes(localStorage.getItem(VIEW_KEY) ?? '') ? 'ai' : 'list' } catch { return 'list' } }

const symbols = { stage: '+', unstage: '−', revert: '↶', open: '↗' }
const statusLabel = (letter: string): string => {
  switch (letter) {
    case 'M': return t('workspace:gitModified')
    case 'A': return t('workspace:gitAdded')
    case 'D': return t('workspace:gitDeleted')
    case 'U': return t('workspace:gitUntracked')
    case 'R': return t('workspace:gitRenamed')
    case 'C': return t('workspace:gitCopied')
    case 'T': return t('workspace:gitTypeChanged')
    case '!': return t('workspace:gitConflict')
    default: return letter
  }
}

// VS Code SCM 저장소 보기처럼 이름이 같을 때만 상위 폴더 경로를 표시한다.
export function repositoryLabels(projectPath: string, repos: readonly string[]): string[] {
  const root = projectPath.replace(/\\/g, '/').replace(/\/$/, '')
  const separator = /^(?:[A-Za-z]:|\/\/)/.test(root) ? '\\' : '/'
  const names = repos.map(value => baseName(value === '.' ? root : value) || separator)
  return repos.map((value, index) => {
    const name = names[index]
    if (names.indexOf(name) === names.lastIndexOf(name)) return name
    let parent = parentOf(value)
    if (value === '.') {
      parent = parentOf(root) || '/'
      const prefix = parent.match(/^(?:[A-Za-z]:\/|\/\/[^/]+\/|\/)/)?.[0] ?? ''
      if (parent.slice(prefix.length).includes('/')) parent = `${prefix}…/${baseName(parent)}`
      if (/^[A-Za-z]:$/.test(parent)) parent += '/'
    }
    return `${name} (${(parent || './').replace(/\//g, separator)})`
  })
}

export function GitPanel({ projectId, onClone, onCount, visible = true, activePath = null, ...actions }: Props) {
  const [repos, setRepos] = useState<string[]>()
  const [projectPath, setProjectPath] = useState('')
  const [selection, setSelection] = useState<string>()
  const [error, setError] = useState('')
  const repositoryReads = useRef(0)
  const [busy, setBusy] = useState(false)
  const repo = selection !== undefined && repos?.includes(selection) ? selection : repos?.[0]
  const [view, setView] = useState<GitView>(readView)
  const follow = useContext(FollowGit)
  const list = useRef<HTMLDivElement>(null)
  const [target, setTarget] = useState<{ groupId: string }>()
  const choose = (next: GitView) => {
    setView(next)
    try { localStorage.setItem(VIEW_KEY, next) } catch { /* 저장 못 해도 보기는 바뀜 */ }
    console.info(`[Git] 보기 ${next === 'ai' ? 'AI 작업' : '목록'}`)
  }
  useEffect(() => {
    const show = (event: Event) => {
      choose('ai')
      setTarget({ groupId: (event as CustomEvent<string>).detail })
    }
    turnListRequests.addEventListener('show', show)
    return () => turnListRequests.removeEventListener('show', show)
  }, [])
  useEffect(() => {
    if (!visible || view !== 'ai' || !target) return
    const group = list.current?.querySelector<HTMLElement>(`[data-follow-group="${CSS.escape(target.groupId)}"]`)
    group?.focus({ preventScroll: true })
    group?.scrollIntoView({ block: 'start' })
    setTarget(undefined)
  }, [view, visible, target])

  const readRepositories = useCallback(async (refresh = false) => {
    if (!projectId) return
    const sequence = ++repositoryReads.current
    try {
      const values = await api.invoke('git.repositories', projectId, refresh)
      const project = values.length > 1 && values.includes('.')
        ? (await api.invoke('projects.list')).find(item => item.id === projectId)
        : undefined
      if (sequence !== repositoryReads.current) return
      setProjectPath(project?.path ?? '')
      setRepos(values)
      if (!values.length) onCount(0)
      setError('')
    } catch (e) {
      if (sequence === repositoryReads.current) setError(errText(e))
    }
  }, [projectId, onCount])
  useEffect(() => {
    void readRepositories()
    return () => { ++repositoryReads.current }
  }, [readRepositories])
  const rescan = () => { void readRepositories(true) }

  return <ActiveFile.Provider value={{ path: activePath, repo: repo ?? '.' }}><div className="git-panel">
    <div className="advanced-side-head">
      <h2>{t('workspace:sourceControl')}</h2>
      <div className="git-switch" role="group" aria-label={t('workspace:view')}>
        <button type="button" aria-pressed={view === 'list'} onClick={() => choose('list')}>{t('workspace:list')}</button>
        <button type="button" aria-pressed={view === 'ai'} onClick={() => choose('ai')}>{t('workspace:aiTask')}</button>
      </div>
    </div>
    {projectId && view === 'ai' && <div className="git-list" ref={list}><GitFollowGroups follow={follow} /></div>}
    <div className="git-status-view" hidden={view === 'ai'}>
      {error && <pre role="alert" className="git-panel-error">{error}</pre>}
      {repos && repos.length > 1 && <label className="git-repository">{t('workspace:repository')}
        <select value={repo} disabled={busy} onChange={event => {
          onCount(undefined)
          setSelection(event.target.value)
        }}>
          {repositoryLabels(projectPath, repos).map((label, index) => <option key={repos[index]} value={repos[index]}>{label}</option>)}
        </select>
      </label>}
      {projectId && repo !== undefined ? <GitRepository key={repo} projectId={projectId} repo={repo} onCount={onCount}
        onBusy={setBusy} onRescan={rescan} visible={visible && view === 'list'} {...actions} />
        : projectId && !repos && !error ? <p role="status">{t('workspace:findingRepositories')}</p>
        : <div className="git-panel-empty">
          {!error && <p>{t('workspace:noRepository')}</p>}
          {!error && <button type="button" onClick={onClone}>{t('menu:cloneRepository')}</button>}
          {projectId && <button type="button" onClick={rescan}>{t('workspace:refresh')}</button>}
        </div>}
    </div>
  </div></ActiveFile.Provider>
}

function GitRepository({ projectId, repo, onCount, onBusy, onRescan, onChanged, onOpenFile, onOpenDiff, visible }: {
  projectId: string
  visible: boolean
  repo: string
  onCount: Props['onCount']
  onBusy: (busy: boolean) => void
  onRescan: () => void
} & Pick<Props, 'onChanged' | 'onOpenFile' | 'onOpenDiff'>) {
  const [status, setStatus] = useState<GitStatusResult>()
  const [lines, setLines] = useState<GitLines>()
  const follow = useContext(FollowGit)
  const [readError, setReadError] = useState('')
  const [operationError, setOperationError] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const working = useRef(false)
  const reading = useRef(0)
  const mounted = useRef(false)
  const refresh = useCallback(async () => {
    const sequence = ++reading.current
    try {
      const value = await api.invoke('git.repoStatus', projectId, repo)
      if (sequence !== reading.current) return
      setStatus(value)
      setReadError('')
      onCount(new Set(value.marks.map(([file]) => file)).size)
    } catch (e) {
      if (sequence === reading.current) setReadError(errText(e))
    }
  }, [projectId, repo, onCount])

  useEffect(() => {
    mounted.current = true
    void refresh()
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = api.onFsChanged(event => {
      if (event.projectId !== projectId || (repo !== '.' && event.relPath !== repo && !event.relPath.startsWith(repo + '/'))) return
      clearTimeout(timer)
      timer = setTimeout(() => { if (!working.current) void refresh() }, 220)
    })
    // .git/HEAD·index·refs 변화(한울 밖 커밋·스테이징·브랜치 전환)는 300ms 모아 git status 한 번
    let gitTimer: ReturnType<typeof setTimeout> | undefined
    let gitHits = 0
    const offGit = api.onGitChanged(event => {
      if (event.projectId !== projectId || event.repo !== repo) return
      gitHits++
      clearTimeout(gitTimer)
      gitTimer = setTimeout(() => {
        const hits = gitHits
        gitHits = 0
        if (working.current) return
        const started = performance.now()
        console.info(`[Git] 상태 바뀜 ${repo} (${hits}건) → 다시 읽기`)
        void refresh().then(() => console.info(`[Git] 다시 읽기 완료 ${repo} ${Math.round(performance.now() - started)}ms`))
      }, 300)
    })
    return () => {
      mounted.current = false
      ++reading.current
      clearTimeout(timer)
      clearTimeout(gitTimer)
      unsubscribe()
      offGit()
      onBusy(false)
    }
  }, [projectId, repo, refresh, onBusy])

  // 줄 수는 Git 탭이 보일 때만, 상태가 바뀐 뒤 잠깐 모아서 한 번 센다(못 읽어도 목록은 그대로, 숫자만 빠짐).
  useEffect(() => {
    if (!visible || !status) return
    let alive = true
    const timer = setTimeout(() => {
      const untracked = status.marks.filter(([, mark]) => mark === '??').map(([file]) => file)
      void api.invoke('git.lineCounts', projectId, repo, untracked).then(counts => { if (alive) setLines(counts) })
        .catch(e => { if (alive) { setLines(undefined); console.info('[Git] 줄 수 읽기 오류', errText(e)) } })
    }, 300)
    return () => { alive = false; clearTimeout(timer) }
  }, [visible, status, projectId, repo])
  const updateDiff = () => gitStatusUpdates.dispatchEvent(new CustomEvent('changed', { detail: projectId }))
  const operate = async (operation: GitOperation) => {
    if (working.current) return
    working.current = true
    setBusy(true)
    onBusy(true)
    setOperationError('')
    try {
      const changed = await api.invoke('git.operate', projectId, repo, operation)
      if (changed && operation.action === 'commit' && mounted.current) setMessage('')
    } catch (e) {
      if (mounted.current) setOperationError(errText(e))
    } finally {
      if (mounted.current) {
        await refresh()
        if (mounted.current) {
          setBusy(false)
          onBusy(false)
          onChanged?.()
          updateDiff()
        }
      }
      working.current = false
    }
  }
  const projectPath = (file: string) => repo === '.' ? file : `${repo}/${file}`
  return <>
    {(operationError || readError) && <pre role="alert" className="git-panel-error">{operationError || readError}</pre>}
    {!status && !readError && <p role="status">{t('workspace:loadingGit')}</p>}
    <GitRepositoryView lines={lines} status={status} busy={busy} readFailed={!!readError} message={message} onMessage={setMessage}
      onRefresh={() => { setOperationError(''); onRescan(); void refresh(); onChanged?.(); updateDiff() }} onOperate={operation => void operate(operation)}
      onOpenFile={onOpenFile && (file => {
        const path = projectPath(file)
        void api.invoke('fs.resolve', projectId, path).then(({ outside }) => {
          if (outside) throw new Error(t('workspace:outsideFile'))
          if (mounted.current) onOpenFile(path, false)
        }).catch(e => { if (mounted.current) setOperationError(errText(e)) })
      })}
      onOpenDiff={(follow?.pickGit || onOpenDiff) && ((file, staged) => {
        const request: GitDiffRequest = { repo, path: file, staged, indexOnly: staged }
        if (follow?.pickGit) {
          follow.pickGit(request, projectPath(file), staged ? 'headIndex' : 'indexWorktree')
          return
        }
        onOpenDiff!({ kind: 'diff', key: `${projectPath(file)} (${staged ? '스테이징됨' : '작업 트리'})`,
          title: `${baseName(file)} · ${gitDiffLabel(request)}`, state: request })
      })} />
  </>
}

export function GitRepositoryView({ status, busy, readFailed, message, onMessage, onRefresh, onOperate, onOpenFile, onOpenDiff, lines }: {
  lines?: GitLines
  status?: GitStatusResult
  busy: boolean
  readFailed?: boolean
  message: string
  onMessage: (message: string) => void
  onRefresh: () => void
  onOperate: (operation: GitOperation) => void
  onOpenFile?: (file: string) => void
  onOpenDiff?: (file: string, staged: boolean) => void
}) {
  const branch = status?.branch
  const marks = new Map(status?.marks)
  const { staged, changes } = gitSections(status?.marks ?? [])
  const ref = branch?.detached ? t('workspace:detachedHead') : branch?.unborn ? t('workspace:unbornBranch', { name: branch.name ?? '–' }) : branch?.name ?? '–'
  const disabled = busy || !status || readFailed
  const canCommit = !disabled && !!message.trim() && (staged.length > 0 || changes.length > 0)
  return <div className="git-list" aria-busy={busy}>
    <div className="git-branch">
      <GitIcon name="branch" />
      <span className="git-ref" title={ref}>{ref}</span>
      <button type="button" className="git-sync" aria-label={t('workspace:syncChanges')} title={branch?.upstream ?? t('workspace:syncChanges')}
        disabled={disabled || !branch || branch.detached || branch.unborn} onClick={() => onOperate({ action: 'sync' })}>
        <GitIcon name="sync" />
        <span>{branch?.gone ? t('workspace:noRemote') : branch?.upstream ? `↑${branch.ahead ?? 0} ↓${branch.behind ?? 0}` : t('workspace:sync')}</span>
      </button>
      <button type="button" className="git-tool" aria-label={t('workspace:refresh')} title={t('workspace:refresh')} disabled={busy} onClick={onRefresh}><GitIcon name="refresh" /></button>
    </div>
    {status && <>
      <form className="git-commit" onSubmit={event => {
        event.preventDefault()
        if (canCommit) onOperate({ action: 'commit', message: message.trim() })
      }}>
        <input aria-label={t('workspace:commitMessage')} placeholder={t('workspace:commitMessage')} required value={message} disabled={disabled} onChange={event => onMessage(event.target.value)} />
        <button type="submit" className="git-primary" disabled={!canCommit}>{t('workspace:commit')}</button>
        {changes.length > 0 && staged.length === 0 && !changes.some(file => file.letter === '!') &&
          <p>{t('workspace:commitStageHint')}</p>}
      </form>
      <GitSection staged files={staged} lines={lines?.staged} marks={marks} disabled={!!disabled} onOperate={onOperate} onOpenDiff={onOpenDiff} onOpenFile={onOpenFile} />
      <GitSection staged={false} files={changes} lines={lines?.changes} marks={marks} disabled={!!disabled} onOperate={onOperate} onOpenDiff={onOpenDiff} onOpenFile={onOpenFile} />
      {!staged.length && !changes.length && <p>{t('workspace:noChanges')}</p>}
    </>}
  </div>
}

function GitSection({ staged, files, lines, marks, disabled, onOperate, onOpenDiff, onOpenFile }: {
  staged: boolean
  lines?: GitLines['staged']
  files: GitEntry[]
  marks: ReadonlyMap<string, string>
  disabled: boolean
} & Pick<Parameters<typeof GitRepositoryView>[0], 'onOperate' | 'onOpenDiff' | 'onOpenFile'>) {
  const [open, setOpen] = useState(true)
  const id = useId()
  const title = staged ? t('workspace:stagedChanges') : t('workspace:changes')
  const action: GitFileAction = staged ? 'unstage' : 'stage'
  const dup = duplicateNames(files)
  return <section className="git-group" aria-label={title}>
    <div className="git-group-head">
      <button type="button" className="git-group-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span> {title} <span className="git-count">{files.length}</span>
      </button>
      <GitAction action={action} label={staged ? t('workspace:unstageAll') : t('workspace:stageAll')} disabled={disabled || !files.length}
        onClick={() => onOperate({ action, paths: files.map(file => file.path) })} />
      {!staged && <GitAction action="revert" label={t('workspace:discardAll')} disabled={disabled || !files.length}
        onClick={() => onOperate({ action: 'revert', paths: files.map(file => file.path) })} />}
    </div>
    <div id={id} hidden={!open}>
      {files.map(entry => <GitRow key={entry.path} entry={entry} staged={staged} counts={lines?.[entry.path]} showPath={dup.has(baseName(entry.path))} marks={marks}
        disabled={disabled} onOperate={onOperate} onOpenDiff={onOpenDiff} onOpenFile={onOpenFile} />)}
    </div>
  </section>
}

type RowActions = Pick<Parameters<typeof GitRepositoryView>[0], 'onOperate' | 'onOpenDiff' | 'onOpenFile'>

function GitRow({ entry: { path, letter, kind }, staged, showPath, marks, disabled, onOperate, onOpenDiff, onOpenFile, counts }: {
  entry: GitEntry
  counts?: readonly [number, number]
  staged: boolean
  showPath: boolean
  marks: ReadonlyMap<string, string>
  disabled: boolean
} & RowActions) {
  const action: GitFileAction = staged ? 'unstage' : 'stage'
  const name = baseName(path)
  const mark = marks.get(path)
  const missing = mark?.[1] === 'D' || (mark?.[0] === 'D' && mark[1] === ' ')
  const active = useContext(ActiveFile)
  const current = active.path !== null && active.path === (active.repo === '.' ? path : `${active.repo}/${path}`)
  return <div className={`git-row git-${kind}`} aria-current={current || undefined}>
    <GitFileButton entry={{ path, letter, kind }} counts={counts} showPath={showPath} staged={staged}
      onClick={onOpenDiff && (() => onOpenDiff(path, staged))} disabled={disabled} />
    <div className="git-row-actions">
      <GitAction action={action} label={staged ? t('workspace:unstageFile', { name }) : t('workspace:stageFile', { name })} disabled={disabled}
        onClick={() => onOperate({ action, paths: [path] })} />
      {!staged && <GitAction action="revert" label={t('workspace:discardFile', { name })} disabled={disabled}
        onClick={() => onOperate({ action: 'revert', paths: [path] })} />}
      <GitAction action="open" label={t('workspace:openNamedFile', { name })} disabled={disabled || missing || !onOpenFile} onClick={() => onOpenFile?.(path)} />
    </div>
  </div>
}

function GitFileButton({ entry: { path, letter, kind }, staged, showPath, counts, onClick, disabled }: {
  entry: GitEntry
  counts?: readonly [number, number]
  staged?: boolean
  showPath: boolean
  onClick?: () => void
  disabled?: boolean
}) {
  const label = statusLabel(letter)
  return <button type="button" className="git-file" title={path} aria-label={staged ? t('workspace:openStagedChange', { path, status: label }) : t('workspace:openChange', { path, status: label })}
    disabled={disabled || !onClick} onClick={onClick}>
    <span className={`git-name git-${kind}`}>{baseName(path)}</span>
    {counts ? <span className="git-lines" aria-label={t('workspace:lineCounts', { added: counts[0], deleted: counts[1] })}><span>+{counts[0]}</span><span>−{counts[1]}</span></span> : <span />}
    <span className="git-status" title={label}>{letter}</span>
    {showPath && <span className="git-path">{parentOf(path) || '.'}</span>}
  </button>
}

export function GitFollowGroups({ follow }: { follow?: FollowGitLink }) {
  const active = useContext(ActiveFile).path
  const groups = follow?.groups ?? []
  const latestLead = groups.find(group => !group.team)
  const renderGroup = ({ id, title, files }: FollowGitLink['groups'][number]) => {
    const entries = files.map(({ path, kind }): GitEntry => ({ path,
      ...(kind === 'unlink' ? { letter: 'D', kind: 'deleted' } : kind === 'add' ? { letter: 'A', kind: 'added' } : { letter: 'M', kind: 'modified' }) }))
    const duplicates = duplicateNames(entries)
    return <section className="git-group" key={id} data-follow-group={id} aria-label={title} tabIndex={-1}>
      <div className="git-group-head">
        <h3 className="git-task-title" title={title}>{title} <span className="git-count">{files.length}</span></h3>
      </div>
      {entries.map(entry => <div key={entry.path} className={`git-row git-${entry.kind}`} aria-current={entry.path === active || undefined}>
        <GitFileButton entry={entry} counts={id === latestLead?.id ? follow?.turnCounts.get(entry.path) : undefined}
          showPath={duplicates.has(baseName(entry.path))} onClick={() => follow?.pickTurn(entry.path, id)} />
      </div>)}
    </section>
  }
  return <>{groups.length ? groups.map(renderGroup) : <p>{t('workspace:noChanges')}</p>}</>
}

function GitAction({ action, label, disabled, onClick }: { action: GitFileAction | 'open'; label: string; disabled: boolean; onClick: () => void }) {
  return <button type="button" className="git-tool" aria-label={label} title={label} disabled={disabled} onClick={onClick}>{symbols[action]}</button>
}

function GitIcon({ name }: { name: 'branch' | 'refresh' | 'sync' }) {
  return <svg className="git-icon" viewBox="0 0 20 20" aria-hidden="true">
    {name === 'branch' ? <><circle cx="5" cy="4" r="2" /><circle cx="5" cy="16" r="2" /><circle cx="13" cy="8" r="2" /><path d="M5 6v8m8-4c0 3-4 4-6 4" /></>
      : name === 'refresh' ? <path d="M16 7a6 6 0 1 0 0 6m0-10v4h-4" />
      : <path d="M3 7h14m-4-4 4 4-4 4M17 13H3m4-4-4 4 4 4" />}
  </svg>
}
