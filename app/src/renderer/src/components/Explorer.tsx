import { t } from '../../../shared/i18n'
import { useCallback, useEffect, useMemo, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { TreeEntry } from '@shared/ipc-types'
import { api, errText, parentOf } from '../api'
import { useMenuDismiss } from '../useMenuDismiss'
import { changedDirs, gitKindOf } from '../gitColor'
import { SidebarIcon } from './SidebarIcon'
import './explorer.css'

/** 더블 클릭·Enter로 파일을 열면 편집기에 커서를 둔다 */
export const FOCUS_EDITOR_EVENT = 'hanul:focus-editor'
export const EXPLORER_ATTACH_EVENT = 'hanul:explorer-attach'
export type ExplorerFile = { projectId: string; relPath: string }
export type GitMarks = ReadonlyMap<string, string>

interface Props {
  projectId: string
  name: string
  path: string
  visible?: boolean
  activePath?: string | null
  gitMarks?: GitMarks
  onOpenFile: (rel: string, preview?: boolean) => void
  onRename: (rel: string, name: string) => Promise<string>
  onMove: (rel: string, dir: string) => Promise<string>
  onTrash: (rels: string[]) => Promise<boolean>
  onRefreshGit?: () => void
  onError: (message: string) => void
}

type Dir = TreeEntry[] | 'loading' | { error: string }
type Edit = { kind: 'file' | 'folder'; parent: string; value: string } |
  { kind: 'rename'; parent: string; rel: string; value: string }
type Menu = { x: number; y: number; entry: TreeEntry | null }
type Selection = Pick<TreeEntry, 'relPath' | 'isDir'>
// 잘라내거나 복사해 둔 항목(붙여넣을 때까지 기억)
let clipboard: { projectId: string; rels: string[]; cut: boolean } | null = null
const inFolder = (path: string, folder: string) => path === folder || path.startsWith(folder + '/')
const indent = (depth: number): CSSProperties => ({ paddingInlineStart: 8 + depth * 14 })

export function Explorer(props: Props) {
  return <ProjectExplorer key={`${props.projectId}:${props.path}`} {...props} />
}

function ProjectExplorer({ projectId, name, path, visible = true, activePath, gitMarks,
  onOpenFile, onRename, onMove, onTrash, onRefreshGit, onError }: Props) {
  const [dirs, setDirs] = useState<Record<string, Dir>>({})
  const requests = useRef(new Map<string, symbol>())
  const mounted = useRef(false)
  const [expanded, setExpanded] = useState(() => new Set(['']))
  const [selected, setSelected] = useState<Selection | null>(() => activePath ? { relPath: activePath, isDir: false } : null)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set()) // 여러 개를 골랐을 때만 채운다
  const anchor = useRef<string | null>(null) // Shift로 고를 때 시작점
  const focusNext = useRef<string | null>(null) // 목록이 바뀐 뒤 커서를 둘 줄
  const side = useRef<HTMLDivElement>(null)
  const pickOne = (entry: Selection | null) => { setSelected(entry); setPicked(new Set()); anchor.current = entry?.relPath ?? null }
  const [previousActivePath, setPreviousActivePath] = useState(activePath)
  // 가운데 파일이 바뀐 렌더에서 선택을 옮긴다. 파일이 없는 탭에서는 선택을 유지한다.
  if (activePath !== previousActivePath) {
    setPreviousActivePath(activePath)
    if (activePath) { setSelected({ relPath: activePath, isDir: false }); setPicked(new Set()) }
  }
  const [edit, setEdit] = useState<Edit | null>(null)
  const [busy, setBusy] = useState(false)
  const dragged = useRef<string | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  useMenuDismiss(visible && !!menu, () => setMenu(null), '.advanced-explorer-menu')
  useEffect(() => { if (!visible) setMenu(null) }, [visible])

  const load = useCallback(async (dir: string) => {
    const token = Symbol()
    requests.current.set(dir, token)
    setDirs(prev => Object.hasOwn(prev, dir) ? prev : { ...prev, [dir]: 'loading' })
    let result: Dir
    try { result = await api.invoke('fs.tree', projectId, dir) }
    catch (error) {
      console.error('[탐색기] 폴더 읽기 오류', error)
      result = { error: errText(error) }
    }
    if (requests.current.get(dir) === token) setDirs(prev => ({ ...prev, [dir]: result }))
  }, [projectId])

  const forget = useCallback((rel: string) => {
    for (const dir of requests.current.keys()) if (inFolder(dir, rel)) requests.current.delete(dir)
    setDirs(prev => Object.fromEntries(Object.entries(prev).filter(([dir]) => !inFolder(dir, rel))))
    setExpanded(prev => new Set([...prev].filter(dir => !inFolder(dir, rel))))
    setSelected(prev => prev && inFolder(prev.relPath, rel) ? null : prev)
    setPicked(prev => prev.size ? new Set([...prev].filter(each => !inFolder(each, rel))) : prev)
    setEdit(prev => prev && (inFolder(prev.parent, rel) || (prev.kind === 'rename' && inFolder(prev.rel, rel))) ? null : prev)
    setMenu(prev => prev?.entry && inFolder(prev.entry.relPath, rel) ? null : prev)
  }, [])

  useEffect(() => {
    mounted.current = true
    void load('')
    const pending = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = api.onFsChanged(event => {
      if (event.projectId !== projectId || event.kind === 'change') return
      const parent = parentOf(event.relPath)
      if (event.kind === 'unlink' || event.kind === 'unlinkDir') forget(event.relPath)
      if (!requests.current.has(parent)) return
      pending.add(parent)
      clearTimeout(timer)
      timer = setTimeout(() => {
        for (const dir of pending) if (requests.current.has(dir)) void load(dir)
        pending.clear()
      }, 150)
    })
    return () => { mounted.current = false; off(); clearTimeout(timer); requests.current.clear() }
  }, [projectId, load, forget])

  useLayoutEffect(() => {
    const node = menuRef.current
    if (!menu || !node) return
    node.style.left = `${Math.max(0, Math.min(menu.x, window.innerWidth - node.offsetWidth))}px`
    node.style.top = `${Math.max(0, Math.min(menu.y, window.innerHeight - node.offsetHeight))}px`
    node.querySelector('button')?.focus()
  }, [menu])

  const toggle = (dir: string) => {
    if (!expanded.has(dir) && !requests.current.has(dir)) void load(dir)
    setExpanded(prev => {
      const next = new Set(prev)
      if (!next.delete(dir)) next.add(dir)
      return next
    })
  }

  const refresh = () => {
    const started = performance.now()
    console.info('[탐색기] 새로 고침 시작')
    requests.current.clear()
    setDirs({})
    onRefreshGit?.()
    void Promise.all([...new Set(['', ...expanded])].map(load)).then(() => {
      console.info(`[탐색기] 새로 고침 완료 ${Math.round(performance.now() - started)}ms`)
    })
  }

  const create = (kind: 'file' | 'folder', entry: Selection | null = selected) => {
    const parent = entry ? (entry.isDir ? entry.relPath : parentOf(entry.relPath)) : ''
    setMenu(null)
    const parents = new Set(['', ...expanded, parent])
    for (let dir = parent; dir; dir = parentOf(dir)) parents.add(dir)
    setExpanded(parents)
    for (const dir of parents) if (!requests.current.has(dir)) void load(dir)
    setEdit({ kind, parent, value: '' })
  }

  const submit = async () => {
    if (!edit?.value.trim() || busy) return
    setBusy(true)
    try {
      if (edit.kind === 'rename') {
        const next = await onRename(edit.rel, edit.value)
        if (!mounted.current) return
        if (next !== edit.rel) forget(edit.rel)
        focusNext.current = next
      } else {
        const rel = await api.invoke('fs.create', projectId, edit.parent, edit.value, edit.kind === 'folder')
        if (!mounted.current) return
        if (edit.kind === 'file') onOpenFile(rel)
      }
      setEdit(null)
      await load(edit.parent)
    } catch (error) { onError(errText(error)) }
    finally { setBusy(false) }
  }

  /** 화면에 보이는 순서대로의 항목 */
  const rows = (dir = ''): TreeEntry[] => {
    const entries = expanded.has(dir) && Object.hasOwn(dirs, dir) ? dirs[dir] : undefined
    return Array.isArray(entries) ? entries.flatMap(entry => entry.isDir ? [entry, ...rows(entry.relPath)] : [entry]) : []
  }
  /** 고른 폴더 안의 항목은 폴더와 함께 처리되므로 뺀다 */
  const outermost = (rels: string[]) => rels.filter(rel => !rels.some(other => other !== rel && inFolder(rel, other)))
  const targetsOf = (rel: string) => picked.has(rel) ? [...picked] : [rel]
  const pickRange = (to: string) => {
    const list = rows().map(row => row.relPath)
    const from = list.indexOf(anchor.current ?? selected?.relPath ?? to), end = list.indexOf(to)
    if (from < 0 || end < 0) return
    anchor.current = list[from]
    setPicked(new Set(list.slice(Math.min(from, end), Math.max(from, end) + 1)))
  }
  // 아직 열리지 않은 파일은 열릴 때, 이미 보이는 파일은 바로 커서를 옮긴다
  const focusEditor = (row: HTMLElement) => { row.blur(); window.dispatchEvent(new Event(FOCUS_EDITOR_EVENT)) }
  const startRename = (rel: string) => {
    setMenu(null)
    setEdit({ kind: 'rename', parent: parentOf(rel), rel, value: rel.slice(rel.lastIndexOf('/') + 1) })
  }
  const paste = async (dir: string) => {
    if (clipboard?.projectId !== projectId) return
    const { rels, cut } = clipboard
    setBusy(true)
    try {
      for (const rel of outermost(rels)) {
        // 복사한 폴더를 고른 채 붙여넣으면 그 옆에 만든다
        const target = inFolder(dir, rel) ? parentOf(rel) : dir
        if (cut && parentOf(rel) === target) continue
        const next = cut ? await onMove(rel, target) : await api.invoke('fs.copy', projectId, rel, target)
        if (!mounted.current) return
        focusNext.current = next
        if (cut) { forget(rel); await load(parentOf(rel)) }
        setExpanded(prev => new Set([...prev, target]))
        await load(target)
      }
      if (cut) clipboard = null
      onRefreshGit?.()
    } catch (error) { onError(errText(error)) }
    finally { setBusy(false) }
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const row = (event.target as Element).closest<HTMLElement>('.advanced-explorer-row, .advanced-explorer-heading')
    if (!row || busy || edit || event.altKey || event.metaKey) return
    const list = rows()
    const at = list.findIndex(each => each.relPath === row.dataset.rel)
    const entry = at < 0 ? undefined : list[at]
    const go = (to: TreeEntry | undefined) => {
      if (!to) return
      side.current?.querySelector<HTMLElement>(`[data-rel="${CSS.escape(to.relPath)}"]`)?.focus()
      if (event.shiftKey) { pickRange(to.relPath); setSelected(to) } else pickOne(to)
    }
    const copy = (cut: boolean) => entry && (() => { clipboard = { projectId, rels: targetsOf(entry.relPath), cut } })
    const right = () => {
      if (!entry?.isDir) return
      if (!expanded.has(entry.relPath)) toggle(entry.relPath)
      else if (list[at + 1]?.relPath.startsWith(`${entry.relPath}/`)) go(list[at + 1])
    }
    const left = () => {
      if (!entry) return
      if (entry.isDir && expanded.has(entry.relPath)) toggle(entry.relPath)
      else go(list.find(each => each.relPath === parentOf(entry.relPath)))
    }
    const move: Record<string, (() => void) | undefined> = { ArrowDown: () => go(list[at + 1]), ArrowUp: () => go(list[at - 1]) }
    const plain: typeof move = {
      ...move, ArrowRight: right, ArrowLeft: left,
      Delete: entry && (() => void trash(targetsOf(entry.relPath))),
      F2: entry && (() => { pickOne(entry); startRename(entry.relPath) })
    }
    const control: typeof move = {
      KeyC: copy(false), KeyX: copy(true),
      KeyV: () => void paste(!entry ? '' : entry.isDir ? entry.relPath : parentOf(entry.relPath))
    }
    const action = (event.ctrlKey ? event.shiftKey ? {} : control : event.shiftKey ? move : plain)[event.code]
    if (!action) return
    event.preventDefault()
    event.stopPropagation()
    action()
  }
  useLayoutEffect(() => {
    if (!focusNext.current || edit || busy) return
    const node = side.current?.querySelector<HTMLElement>(`[data-rel="${CSS.escape(focusNext.current)}"]`)
    if (!node) return
    const entry = rows().find(each => each.relPath === focusNext.current)
    focusNext.current = null
    node.focus()
    if (entry) pickOne(entry)
  })

  const trash = async (rels: string[]) => {
    setMenu(null)
    setBusy(true)
    try {
      const gone = outermost(rels)
      const list = rows().map(row => row.relPath)
      const last = list.findLastIndex(each => gone.some(rel => inFolder(each, rel)))
      const left = (each: string) => !gone.some(rel => inFolder(each, rel))
      const next = list.slice(last + 1).find(left) ?? list.slice(0, last + 1).findLast(left)
      if (await onTrash(gone) && mounted.current) {
        gone.forEach(forget)
        focusNext.current = next ?? null
        await Promise.all([...new Set(gone.map(parentOf))].map(load))
      }
    } catch (error) { onError(errText(error)) }
    finally { setBusy(false) }
  }

  const dropInto = (dir: string) => {
    const source = () => {
      const rel = dragged.current
      return rel && !busy && !edit && parentOf(rel) !== dir && !inFolder(dir, rel) ? rel : null
    }
    return {
      onDragOver: (event: DragEvent) => {
        if (!source()) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
      },
      onDrop: async (event: DragEvent) => {
        const rel = source()
        if (!rel) return
        event.preventDefault()
        dragged.current = null
        setBusy(true)
        try {
          const next = await onMove(rel, dir)
          if (mounted.current && next !== rel) {
            forget(rel)
            if (requests.current.has(dir)) await load(dir)
            await load(parentOf(rel))
          }
        } catch (error) { onError(errText(error)) }
        finally { setBusy(false) }
      }
    }
  }

  const runMenu = (action: () => void | Promise<void>) => {
    setMenu(null)
    void (async () => {
      try { await action() }
      catch (error) { onError(errText(error)) }
    })()
  }

  const openMenu = (event: MouseEvent, entry: TreeEntry | null) => {
    event.preventDefault()
    event.stopPropagation()
    if (busy || edit) return
    const bounds = event.currentTarget.getBoundingClientRect()
    if (!entry || !picked.has(entry.relPath)) pickOne(entry)
    setMenu({ x: event.clientX || bounds.left, y: event.clientY || bounds.bottom, entry })
  }

  const input = (depth: number) => edit && <form className="advanced-explorer-input" style={indent(depth)}
    onSubmit={event => { event.preventDefault(); void submit() }}>
    <input autoFocus aria-label={edit.kind === 'rename' ? t('workspace:newName') : t('workspace:name')} value={edit.value} disabled={busy}
      onChange={event => { const value = event.target.value; setEdit(prev => prev && { ...prev, value }) }}
      onKeyDown={event => { if (event.key === 'Escape' && !busy) { if (edit.kind === 'rename') focusNext.current = edit.rel; setEdit(null) } }} />
    <button type="submit" disabled={busy || !edit.value.trim()}>{t('workspace:ok')}</button>
    <button type="button" disabled={busy} onClick={() => setEdit(null)}>{t('common:cancel')}</button>
  </form>

  const mark = (rel?: string) => {
    const value = rel && gitMarks?.get(rel)?.trim()
    return value && value !== '!!' && <span className="advanced-explorer-mark" title={`Git ${value}`}>{value}</span>
  }
  const gitClass = (rel?: string) => { const kind = gitKindOf(gitMarks, rel); return kind ? ` git-${kind}` : '' }
  const dirtyDirs = useMemo(() => changedDirs(gitMarks), [gitMarks])

  const renderDir = (dir: string, depth: number): ReactNode => {
    const entries = Object.hasOwn(dirs, dir) ? dirs[dir] : undefined
    if (!entries || entries === 'loading') return <div className="advanced-explorer-info" style={indent(depth)}>{t('workspace:loading')}</div>
    if (!Array.isArray(entries)) return <div className="advanced-explorer-info error" role="alert" style={indent(depth)}>{entries.error}</div>
    const creating = edit && edit.kind !== 'rename' && edit.parent === dir
    return <>
      {creating && input(depth)}
      {!creating && !entries.length && <div className="advanced-explorer-info" style={indent(depth)}>{t('workspace:empty')}</div>}
      {entries.map(entry => {
        const rel = entry.relPath
        const open = entry.isDir && expanded.has(rel)
        return <div key={rel}>
          {edit?.kind === 'rename' && edit.rel === rel ? input(depth) :
            <button className={`advanced-explorer-row${gitClass(rel)}`} type="button" style={indent(depth)} title={rel} data-rel={rel}
              aria-expanded={entry.isDir ? open : undefined} aria-current={(picked.size ? picked.has(rel) : rel === selected?.relPath) || undefined}
              draggable={!busy && !edit}
              onDragStart={event => {
                dragged.current = rel
                event.dataTransfer.setData('application/x-hanul-file', JSON.stringify({ projectId, relPath: rel, isDir: entry.isDir }))
                event.dataTransfer.effectAllowed = 'copyMove'
              }}
              onDragEnd={() => { dragged.current = null }}
              {...(entry.isDir ? dropInto(rel) : {})}
              onContextMenu={event => openMenu(event, entry)}
              onClick={event => {
                if (busy || edit) return
                if (event.shiftKey) { pickRange(rel); setSelected(entry); return }
                if (event.ctrlKey) {
                  const next = new Set(picked.size ? picked : selected ? [selected.relPath] : [])
                  if (!next.delete(rel)) next.add(rel)
                  setPicked(next)
                  setSelected(entry)
                  anchor.current = rel
                  return
                }
                pickOne(entry)
                if (entry.isDir) toggle(rel)
                else {
                  if (!event.detail) focusEditor(event.currentTarget)
                  onOpenFile(rel, true)
                }
              }}
              onDoubleClick={event => { if (!event.ctrlKey && !event.shiftKey && !busy && !edit && !entry.isDir) { focusEditor(event.currentTarget); onOpenFile(rel, false) } }}>
              <span className="advanced-explorer-symbol" aria-hidden="true">{entry.isDir ? (open ? '▾' : '▸') : '◇'}</span>
              <span className="advanced-explorer-name">{entry.name}</span>
              {entry.isDir && dirtyDirs.has(rel) && <span className="advanced-explorer-dot" title={t('workspace:containsChanges')} aria-label={t('workspace:containsChanges')} />}
              {mark(rel)}
            </button>}
          {open && renderDir(rel, depth + 1)}
        </div>
      })}
    </>
  }

  const entry = menu?.entry
  return <>
    <div className="advanced-side-head">
      <h2>{t('main:explorer')}</h2>
      <div className="advanced-explorer-tools" aria-label={t('workspace:explorerTools')}>
        <button type="button" title={t('workspace:newFile')} aria-label={t('workspace:newFile')} disabled={busy || !!edit} onClick={() => create('file')}><SidebarIcon name="file" /></button>
        <button type="button" title={t('workspace:newFolder')} aria-label={t('workspace:newFolder')} disabled={busy || !!edit} onClick={() => create('folder')}><SidebarIcon name="folder" /></button>
        <button type="button" title={t('workspace:refresh')} aria-label={t('workspace:refresh')} disabled={busy || !!edit} onClick={refresh}><SidebarIcon name="refresh" /></button>
        <button type="button" title={t('workspace:collapseAll')} aria-label={t('workspace:collapseAll')} disabled={busy || !!edit} onClick={() => {
          setExpanded(new Set([''])); pickOne(null)
        }}><SidebarIcon name="fold" /></button>
      </div>
    </div>
    <div className="advanced-side-content" ref={side} onKeyDown={onKeyDown}>
      <div className="advanced-explorer-root">
        <button type="button" className="advanced-explorer-heading" title={path} aria-expanded={expanded.has('')}
          disabled={!!edit} onClick={() => toggle('')} onContextMenu={event => openMenu(event, null)} {...dropInto('')}>
          <span aria-hidden="true">{expanded.has('') ? '▾' : '▸'}</span>
          <span className="advanced-explorer-name">{name}</span>
        </button>
      </div>
      <div className="advanced-explorer-tree" onContextMenu={event => openMenu(event, null)}>
        {expanded.has('') && renderDir('', 1)}
      </div>
    </div>
    {visible && menu && createPortal(<div className="advanced-explorer-menu" ref={menuRef} role="group" aria-label={t('workspace:explorerMenu')}>
      <button type="button" onClick={() => create('file', menu.entry)}>{t('workspace:newFile')}</button>
      <button type="button" onClick={() => create('folder', menu.entry)}>{t('workspace:newFolder')}</button>
      {entry && <>
        <button type="button" onClick={() => runMenu(async () => {
          const file = await api.invoke('fs.resolve', projectId, entry.relPath)
          await navigator.clipboard.writeText(file.absolutePath)
        })}>{t('workspace:copyPath')}</button>
        <button type="button" onClick={() => runMenu(() => entry.isDir
          ? api.invoke('fs.openExternal', projectId, entry.relPath) : api.invoke('fs.showItem', projectId, entry.relPath))}>
          {entry.isDir ? t('workspace:openFolderInExplorer') : t('workspace:revealInExplorer')}
        </button>
        {!entry.isDir && <button type="button" onClick={() => runMenu(() => {
          window.dispatchEvent(new CustomEvent<ExplorerFile>(EXPLORER_ATTACH_EVENT, { detail: { projectId, relPath: entry.relPath } }))
        })}>{t('workspace:attachToChat')}</button>}
        <button type="button" onClick={() => startRename(entry.relPath)}>{t('workspace:rename')}</button>
        <button type="button" onClick={() => void trash(targetsOf(entry.relPath))}>{t('workspace:moveToRecycleBin')}</button>
      </>}
    </div>, document.body)}
  </>
}
