// 편집기 탭: 파일 열기·저장·닫기, 디스크 변경 반영
import { t as translate } from '../../../shared/i18n'
import { useShortcut } from '../shortcuts'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CodexIdeContext, FsChangeEvent } from '@shared/ipc-types'
import { api, baseName, errText } from '../api'
import { monaco } from '../monaco-setup'
import { CopyTracker, readCopy, restoredSource, writeCopy } from './workingCopies'
import type { CopyHeader } from '../../../shared/ipc-types'
import { confirmDialog } from '../confirm'

export interface Tab {
  id: string
  projectId: string
  relPath: string
  name: string
  dirty: boolean
  /** changed: 저장 안 한 내용이 있는데 디스크 파일이 바뀜 / deleted: 디스크에서 지워짐 */
  notice: 'changed' | 'deleted' | null
  outside?: boolean
  size: number
  readOnly: boolean
}

interface ModelInfo {
  model: monaco.editor.ITextModel
  savedVersion?: number
  header: CopyHeader
  tracker: CopyTracker
  discard: boolean
  clean: boolean
  saving?: Promise<boolean>
  /** 마지막으로 디스크에서 읽었거나 저장한 내용 (자기 저장으로 오는 변경 알림을 걸러냄) */
  diskText?: string
  viewState: monaco.editor.ICodeEditorViewState | null
  readSequence: number
}

export type CloseChoice = 'save' | 'discard' | 'cancel'

const matchesPath = (file: string, rel: string): boolean =>
  file.toLowerCase() === rel.toLowerCase() || file.toLowerCase().startsWith(rel.toLowerCase() + '/')

class FileNeedsConfirmation extends Error {}

async function readEditorContent(
  projectId: string, relPath: string, outside: boolean, isCurrent: () => boolean,
  interactive: boolean, approvedSize = 0, allowBinary = false
) {
  const first = await api.invoke('fs.readEditor', projectId, relPath, outside, 0)
  if (!isCurrent()) return
  const { size, version } = first
  const sizeLabel = `${(size / (1024 * 1024)).toFixed(1)}MiB`
  if (!first.bytes && size > approvedSize) {
    const message = translate('workspace:confirmLargeFile', { name: baseName(relPath), size: sizeLabel })
    if (!interactive) throw new FileNeedsConfirmation(message)
    if (!(await confirmDialog({ title: translate('workspace:openLargeFile'), message, confirmLabel: translate('workspace:openAnyway') })) || !isCurrent()) return
  }

  async function decode(asBinary: boolean): Promise<string | undefined> {
    const decoder = new TextDecoder('utf-8', { fatal: !asBinary, ignoreBOM: true })
    const parts: string[] = []
    let offset = 0
    do {
      const chunk = offset === 0 && first.bytes ? first : await api.invoke('fs.readEditor', projectId, relPath, outside, offset, version)
      if (!isCurrent()) return
      const bytes = chunk.bytes
      if (!bytes) throw new Error(translate('workspace:readFailed'))
      try {
        if (!asBinary && bytes.includes(0)) throw new Error('NUL')
        offset += bytes.byteLength
        parts.push(decoder.decode(bytes, { stream: offset < size }))
      } catch {
        throw new FileNeedsConfirmation(translate('workspace:binaryFile'))
      }
    } while (offset < size)
    return parts.join('')
  }

  try {
    const text = await decode(false)
    if (text !== undefined) return { text, size, version, readOnly: false }
  } catch (e) {
    if (!(e instanceof FileNeedsConfirmation)) throw e
    if (!allowBinary) {
      if (!interactive) throw e
      const message = translate('workspace:confirmBinaryFile', { name: baseName(relPath), reason: e.message })
      if (!(await confirmDialog({ title: translate('workspace:openBinaryFile'), message, confirmLabel: translate('workspace:openAnyway') }))) throw e
    }
    if (!isCurrent()) return
    const text = await decode(true)
    if (text !== undefined) return { text, size, version, readOnly: true }
  }
}

export function useFileModels(onError: (msg: string) => void, advanced = false, room?: string) {
  const role = room ? 'room:' + room : advanced ? 'main' : 'mini'
  const stateChanged = useRef(() => {})
  const report = useCallback((error: unknown) => onError(translate('workspace:saveFailed', { error: errText(error) })), [onError])
  const [unsupported, setUnsupported] = useState<{ projectId: string; relPath: string; outside: boolean; reason: string } | null>(null)
  const [tabs, setTabs] = useState<Tab[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [pendingClose, setPendingClose] = useState<Tab | null>(null)
  const [opening, setOpening] = useState<{ projectId: string; name: string } | null>(null)
  const models = useRef(new Map<string, ModelInfo>())
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const viewStates = useRef(new Map<string, monaco.editor.ICodeEditorViewState>())
  const recentEditorIds = useRef<string[]>([])
  useLayoutEffect(() => {
    const open = new Set(tabs.map(tab => tab.id))
    const recent = recentEditorIds.current.filter(id => open.has(id) && id !== activeId)
    recentEditorIds.current = activeId && open.has(activeId) ? [activeId, ...recent] : recent
  }, [activeId, tabs])

  const getCodexIdeContext = (projectId: string): CodexIdeContext | undefined => {
    const projectTabs = new Map(tabs.filter(tab => tab.projectId === projectId && !tab.outside).map(tab => [tab.id, tab]))
    const openTabs = recentEditorIds.current.flatMap(id => {
      const tab = projectTabs.get(id)
      return tab ? [{ path: tab.relPath, label: tab.name }] : []
    }).slice(0, 5)
    const file = activeId ? projectTabs.get(activeId) : undefined
    if (!file) return openTabs.length ? { openTabs } : undefined
    const model = models.current.get(file.id)?.model
    const editors = model ? monaco.editor.getEditors().filter(editor => editor.getModel() === model) : []
    const selection = (editors.find(editor => editor.hasTextFocus()) ?? editors[0])?.getSelection()
    let selectedText: string | undefined
    if (model && selection && !selection.isEmpty()) {
      const start = model.getOffsetAt(selection.getStartPosition())
      const end = model.getPositionAt(Math.min(model.getOffsetAt(selection.getEndPosition()), start + 200_000))
      selectedText = model.getValueInRange(monaco.Range.fromPositions(selection.getStartPosition(), end))
    }
    return { activeFile: { path: file.relPath, selectedText }, openTabs }
  }

  const patch = useCallback((id: string, p: Partial<Tab>) => {
    const next = tabsRef.current.map(t => t.id === id ? { ...t, ...p } : t)
    tabsRef.current = next
    setTabs(next)
  }, [])

  const open = useCallback(
    async (projectId: string, relPath: string, explicitOutside = false, isCurrent: () => boolean = () => true, restoredId?: string, copy?: CopyHeader) => {
      setUnsupported(null)
      const existing = copy ? undefined : tabsRef.current.find((t) => t.projectId === projectId && t.relPath.toLowerCase() === relPath.toLowerCase())
      if (existing) {
        setActiveId(existing.id)
        return existing.id
      }
      const id = restoredId && !models.current.has(restoredId) ? restoredId : crypto.randomUUID()
      let openedOutside = explicitOutside
      const started = performance.now()
      const request = { projectId, name: baseName(relPath) }
      setOpening(request)
      console.info('[편집기] 열기 시작', relPath)
      try {
        const backup = copy && await readCopy(api, copy.copyId)
        let content: Awaited<ReturnType<typeof readEditorContent>>
        let missing = false
        try {
          const resolved = await api.invoke('fs.resolve', projectId, relPath)
          if (!isCurrent()) return
          if (resolved.outside && !explicitOutside && !(await confirmDialog({ title: translate('workspace:openOutsideFile'), message: translate('workspace:confirmOutsideLocation', { path: resolved.absolutePath }), confirmLabel: translate('workspace:open') }))) return
          openedOutside = resolved.outside
          relPath = openedOutside ? resolved.absolutePath : resolved.relPath
          if (copy && resolved.missing) missing = true
          else content = await readEditorContent(projectId, relPath, openedOutside, isCurrent, true)
        } catch (error) {
          if (!copy) throw error
          // 원본을 확인할 수 없어도 복구본은 그대로 연다.
        }
        if (!isCurrent() || (!content && !copy)) return
        const outside = openedOutside
        const size = content?.size ?? 0
        const readOnly = content?.readOnly ?? false
        const opened = tabsRef.current.find(t => copy ? models.current.get(t.id)?.header.copyId === copy.copyId :
          t.projectId === projectId && t.relPath.toLowerCase() === relPath.toLowerCase())
        if (opened) { setActiveId(opened.id); return opened.id }
        const uri = monaco.Uri.from({ scheme: 'file', path: `/${projectId}/${id}/${relPath}` })
        const original = content?.text
        const { text, notice } = copy ? restoredSource(copy, backup!, content, missing) : { text: original!, notice: null }
        const model = monaco.editor.createModel(text, undefined, uri)
        const savedVersion = notice ? undefined : model.getAlternativeVersionId()
        if (copy) {
          if (!notice) model.pushEditOperations([], [{ range: model.getFullModelRange(), text: backup! }], () => null)
          if (model.getEOL() !== copy.eol) model.pushEOL(copy.eol === '\r\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF)
          model.pushStackElement()
        }
        const header: CopyHeader = { projectId, modelId: id, relPath, outside, role, copyId: copy?.copyId ?? '',
          baseVersion: copy?.baseVersion ?? content!.version, eol: model.getEOL(), bom: false }
        const tracker = new CopyTracker(async () => {
          if (info.discard || info.clean) {
            if (header.copyId) await api.invoke('copy.remove', header.copyId)
            header.copyId = ''
            return
          }
          header.eol = model.getEOL()
          header.bom = model.getValueLength(undefined, true) !== model.getValueLength()
          await writeCopy(api, header, model.createSnapshot(false))
        }, report, () => stateChanged.current())
        const info: ModelInfo = { model, header, tracker, discard: false, clean: !copy, savedVersion, diskText: original, viewState: null, readSequence: 0 }
        models.current.set(id, info)
        stateChanged.current()
        model.onDidChangeContent(() => {
          const dirty = model.getAlternativeVersionId() !== info.savedVersion
          info.clean = !dirty
          tracker.change(!dirty)
          const t = tabsRef.current.find((x) => x.id === id)
          if (t && t.dirty !== dirty) patch(id, { dirty })
        })
        const title = outside ? translate('workspace:outsideName', { path: relPath }) : baseName(relPath)
        const duplicate = copy && tabsRef.current.some(t => t.projectId === projectId && t.relPath === relPath)
        const name = duplicate ? `${title} (${copy.copyId})` : title
        const next: Tab[] = [...tabsRef.current, { id, projectId, relPath, name, dirty: !!copy, notice, outside, size, readOnly }]
        tabsRef.current = next
        setTabs(next)
        setActiveId(id)
        console.info('[편집기] 열기 완료', relPath, `${size}바이트 ${Math.round(performance.now() - started)}ms`)
        return id
      } catch (e) {
        if (!isCurrent()) return
        if (e instanceof FileNeedsConfirmation) {
          if (advanced) setUnsupported({ projectId, relPath, outside: openedOutside, reason: e.message })
          return
        }
        console.error('[편집기] 열기 오류', relPath, `${Math.round(performance.now() - started)}ms`, e)
        onError(translate('workspace:fileOpenFailed', { error: errText(e) }))
      } finally {
        setOpening(current => current === request ? null : current)
      }
    },
    [onError, patch, advanced, role, report]
  )

  const restore = useCallback(async (project: string, alive: () => boolean) => {
    const copies = await api.invoke('copy.list', project, role)
    const skipped = new Set<string>()
    for (const h of copies) {
      if (!alive()) break
      if ([...models.current.values()].some(m => m.header.copyId === h.copyId)) continue
      if (!await open(project, h.relPath, false, alive, h.modelId, h)) skipped.add(h.relPath)
    }
    return { recovered: tabsRef.current.filter(tab => tab.projectId === project && tab.dirty), skipped }
  }, [role, open])

  const saveModel = useCallback(
    async (id: string, overwrite: boolean): Promise<boolean> => {
      const t = tabsRef.current.find((x) => x.id === id)
      const info = models.current.get(id)
      if (!t || !info || t.readOnly) return false
      const started = performance.now()
      console.info('[편집기] 저장 시작', t.relPath)
      try {
        const version = info.model.getAlternativeVersionId()
        const snapshot = info.model.createSnapshot(true)
        const parts: string[] = []
        for (let part = snapshot.read(); part !== null; part = snapshot.read()) parts.push(part)
        const text = parts.join('')
        // 지워졌다는 안내를 본 뒤의 저장은 다시 만드는 것이므로 없는 상태를 기준으로 비교한다
        const expected = overwrite ? undefined : t.notice === 'deleted' ? null : info.header.baseVersion
        const result = await api.invoke('fs.write', t.projectId, t.relPath, text, t.outside, expected)
        if (result.conflict) {
          console.info('[편집기] 저장 멈춤', t.relPath, result.conflict)
          if (models.current.get(id) !== info) return false
          patch(id, { notice: result.conflict })
          onError(translate(result.conflict === 'deleted' ? 'workspace:saveStoppedDeleted' : 'workspace:saveStoppedChanged', { name: t.name }))
          return false
        }
        info.header.baseVersion = result.version
        info.savedVersion = version
        info.diskText = text
        info.readSequence++
        if (models.current.get(id) !== info) return true
        info.clean = info.model.getAlternativeVersionId() === version
        patch(id, { dirty: !info.clean, notice: null })
        info.tracker.change()
        await info.tracker.flush()
        console.info('[편집기] 저장 완료', t.relPath, Math.round(performance.now() - started), 'ms')
        return true
      } catch (e) {
        console.error('[편집기] 저장 오류', t.relPath, Math.round(performance.now() - started), 'ms', e)
        onError(translate('workspace:saveFailed', { error: errText(e) }))
        return false
      }
    },
    [onError, patch]
  )

  const save = useCallback((id: string, overwrite = false) => {
    const info = models.current.get(id)
    if (!info) return Promise.resolve(false)
    info.saving ??= saveModel(id, overwrite).finally(() => { info.saving = undefined; stateChanged.current() })
    stateChanged.current()
    return info.saving
  }, [saveModel])

  const discardModels = useCallback(async (ids: string[]) => {
    const entries = ids.flatMap(id => models.current.get(id) ?? [])
    try {
      await Promise.all(entries.map(async info => {
        info.discard = true
        info.tracker.change()
        await info.tracker.flush()
      }))
    } catch (error) {
      for (const info of entries) info.tracker.change()
      throw error
    } finally {
      for (const info of entries) info.discard = false
    }
  }, [])

  const dispose = useCallback((id: string) => {
    models.current.get(id)?.model.dispose()
    models.current.delete(id)
    stateChanged.current()
    const ts = tabsRef.current
    const i = ts.findIndex((t) => t.id === id)
    const next = ts.filter((t) => t.id !== id)
    tabsRef.current = next
    setTabs(next)
    setActiveId((a) => (a === id ? (next[Math.min(i, next.length - 1)]?.id ?? null) : a))
  }, [])

  const close = useCallback(
    (id: string) => {
      const t = tabsRef.current.find((x) => x.id === id)
      if (!t) return
      if (t.dirty) setPendingClose(t)
      else dispose(id)
    },
    [dispose]
  )

  const resolveClose = useCallback(
    async (choice: CloseChoice) => {
      const t = pendingClose
      setPendingClose(null)
      if (!t || choice === 'cancel') return
      const info = models.current.get(t.id)
      if (!info) return
      const version = info.model.getVersionId()
      try {
        if (choice === 'save' && !(await save(t.id))) return
        if (choice === 'discard') await discardModels([t.id])
        if (info.model.getVersionId() !== version) {
          info.tracker.change()
          onError(translate('workspace:changedWhileClosing'))
          return
        }
        dispose(t.id)
      } catch (error) { report(error) }
    },
    [pendingClose, save, dispose, discardModels, report, onError]
  )

  /** 디스크 내용으로 다시 읽는다 (저장 안 한 내용은 버림) */
  const reload = useCallback(
    async (id: string) => {
      const t = tabsRef.current.find((x) => x.id === id)
      const info = models.current.get(id)
      if (!t || !info) return
      if (info.model.getAlternativeVersionId() !== info.savedVersion && !(await confirmDialog({ title: translate('workspace:unsavedChanges'),
        message: translate('workspace:confirmReload', { name: t.name }), confirmLabel: translate('workspace:reloadFromDisk'), danger: true }))) return
      const sequence = ++info.readSequence
      const editVersion = info.model.getAlternativeVersionId()
      const isCurrent = () => models.current.get(id) === info && info.readSequence === sequence
      try {
        const content = await readEditorContent(t.projectId, t.relPath, !!t.outside, isCurrent, true, t.size, t.readOnly)
        if (!content || !isCurrent() || info.model.getAlternativeVersionId() !== editVersion) return
        const { text, size, readOnly } = content
        if (info.model.getAlternativeVersionId() !== info.savedVersion || info.diskText !== text) info.model.setValue(text)
        info.diskText = text
        info.header.baseVersion = content.version
        info.savedVersion = info.model.getAlternativeVersionId()
        info.clean = true
        info.tracker.change(true)
        patch(id, { dirty: false, notice: null, size, readOnly })
      } catch (e) {
        if (isCurrent() && !(e instanceof FileNeedsConfirmation)) onError(translate('workspace:reloadFailed', { error: errText(e) }))
      }
    },
    [onError, patch]
  )

  /** 디스크 내용과 저장하지 않은 내용을 나란히 볼 수 있게 읽는다 */
  const readComparison = useCallback(async (id: string) => {
    const t = tabsRef.current.find(x => x.id === id)
    const info = models.current.get(id)
    if (!t || !info) return
    const isCurrent = () => models.current.get(id) === info
    try {
      const content = await readEditorContent(t.projectId, t.relPath, !!t.outside, isCurrent, true, t.size, t.readOnly)
      if (content && isCurrent()) return { original: content.text, modified: info.model.getValue(undefined, true) }
    } catch (e) {
      if (isCurrent()) onError(translate('workspace:compareFailed', { error: errText(e) }))
    }
  }, [onError])

  const dismissNotice = useCallback((id: string) => patch(id, { notice: null }), [patch])

  // 디스크 변경: 저장 안 한 내용이 없으면 새로 읽고, 있으면 알림만 띄운다
  useEffect(() => {
    const onChange = async (e: FsChangeEvent): Promise<void> => {
      for (const t of tabsRef.current) {
        if (t.projectId !== e.projectId) continue
        const hit = t.relPath === e.relPath || (e.kind === 'unlinkDir' && t.relPath.startsWith(e.relPath + '/'))
        if (!hit) continue
        const info = models.current.get(t.id)
        if (!info) continue
        if (e.kind === 'unlink' || e.kind === 'unlinkDir') {
          info.readSequence++
          patch(t.id, { notice: 'deleted' })
          continue
        }
        if (e.kind !== 'change' && e.kind !== 'add') continue
        const sequence = ++info.readSequence
        const isCurrent = () => models.current.get(t.id) === info && info.readSequence === sequence
        let content: Awaited<ReturnType<typeof readEditorContent>>
        try {
          content = await readEditorContent(t.projectId, t.relPath, !!t.outside, isCurrent, false, t.size, t.readOnly)
        } catch (err) {
          if (isCurrent()) {
            patch(t.id, { notice: 'changed' })
            if (!(err instanceof FileNeedsConfirmation)) onError(translate('workspace:changedFileFailed', { error: errText(err) }))
          }
          continue
        }
        if (!content || !isCurrent()) continue
        const { text, size, readOnly } = content
        if (text === info.diskText) {
          // 되살린 편집본(savedVersion 없음)은 원본이 이미 달라진 것이라 기준을 옮기지 않는다
          const sameBase = info.savedVersion !== undefined
          if (sameBase && info.header.baseVersion !== content.version) {
            info.header.baseVersion = content.version
            if (!info.clean) info.tracker.change(true)
          }
          const settled = t.notice === 'deleted' || (sameBase && t.notice === 'changed')
          if (settled || size !== t.size || readOnly !== t.readOnly) {
            patch(t.id, { size, readOnly, ...(settled ? { notice: null } : {}) })
          }
          continue
        }
        if (info.model.getAlternativeVersionId() !== info.savedVersion) {
          patch(t.id, { notice: 'changed' })
        } else {
          info.diskText = text
          info.model.setValue(text)
          info.header.baseVersion = content.version
          info.savedVersion = info.model.getAlternativeVersionId()
          info.clean = true
          info.tracker.change(true)
          patch(t.id, { dirty: false, notice: null, size, readOnly })
        }
      }
    }
    return api.onFsChanged((e) => void onChange(e))
  }, [onError, patch])

  const dirtyVersion = (id: string) => {
    const info = models.current.get(id)
    const version = info?.model.getAlternativeVersionId()
    return version === info?.savedVersion ? undefined : version
  }

  // Ctrl+S 저장(기본 모드)
  const activeRef = useRef(activeId)
  activeRef.current = activeId
  useShortcut('save', () => { if (activeRef.current) void save(activeRef.current) }, !advanced)

  const rename = async (projectId: string, rel: string, name: string): Promise<string> => {
    const next = await api.invoke('fs.rename', projectId, rel, name)
    const updated = tabsRef.current.map((tab) => {
      if (tab.projectId !== projectId || !matchesPath(tab.relPath, rel)) return tab
      const relPath = next + tab.relPath.slice(rel.length)
      const info = models.current.get(tab.id)
      if (info) {
        info.header.relPath = relPath
        if (tab.dirty) info.tracker.change(true)
      }
      return { ...tab, relPath, name: baseName(relPath), notice: null }
    })
    tabsRef.current = updated
    setTabs(updated)
    return next
  }

  const trash = async (projectId: string, rel: string | string[], onTrashed?: (ids: string[]) => void): Promise<boolean> => {
    const affected = tabsRef.current.filter((tab) => tab.projectId === projectId && [rel].flat().some(each => matchesPath(tab.relPath, each)))
    if (affected.some(tab => dirtyVersion(tab.id) !== undefined) &&
        !(await confirmDialog({ title: translate('workspace:unsavedChanges'), message: translate('workspace:discardAndTrash'), confirmLabel: translate('workspace:continue'), danger: true }))) return false
    if (!(await api.invoke('fs.trash', projectId, rel))) return false
    const ids = affected.map(tab => tab.id)
    await discardModels(ids)
    if (onTrashed) onTrashed(ids)
    else ids.forEach(dispose)
    return true
  }

  return { stateChanged, restore, discardModels, viewStates, dirtyVersion, getTab: (id: string) => tabsRef.current.find(t => t.id === id), getCodexIdeContext, opening, unsupported, setUnsupported, dispose, rename, trash, tabs, activeId, setActiveId, open, save, close, pendingClose, resolveClose, reload, readComparison, dismissNotice, models }
}
