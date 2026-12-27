// 설정 › 단축키: 찾기·바꾸기·없애기·기본값으로 되돌리기
import { t } from '../../../shared/i18n'
import { useState } from 'react'
import { assignKey, conflictsOf, keyLabel, keyOf, keyProblem, SHORTCUT_IDS, SHORTCUTS, strokeOf, type ShortcutId, type ShortcutKeys } from '@shared/shortcuts'
import { errText } from '../api'
import { confirmDialog } from '../confirm'
import { saveKeys, useKeyRecorder, useShortcutKeys } from '../shortcuts'
import './shortcutsSettings.css'

const names = (ids: ShortcutId[]) => ids.map(id => `'${SHORTCUTS[id].label}'`).join(', ')

/** 새 키를 누르는 칸. Enter로 저장, Esc로 취소 */
function KeyRecorder({ id, keys, onSave, onCancel }: { id: ShortcutId; keys: ShortcutKeys; onSave: (key: string) => void; onCancel: () => void }) {
  const [strokes, setStrokes] = useState<string[]>([])
  const key = strokes.join(' ')
  const problem = key ? keyProblem(key) : undefined
  const conflicts = key && !problem ? conflictsOf(id, key, keys) : []
  useKeyRecorder(event => {
    if (event.repeat) return
    const stroke = strokeOf({ code: event.code, ctrl: event.ctrlKey, shift: event.shiftKey, alt: event.altKey, meta: event.metaKey })
    if (stroke === 'Escape') onCancel()
    else if (stroke === 'Enter' || stroke === 'NumpadEnter') { if (key && !problem) onSave(key) }
    else if (stroke) setStrokes(before => before.length === 1 && !problem ? [...before, stroke] : [stroke])
  })
  return <div className="shortcut-recorder" role="status">
    {key ? <kbd>{keyLabel(key)}</kbd> : <span>{t('settings:pressKey')}</span>}
    <small className={problem || conflicts.length ? 'warn' : 'muted'}>{problem ?? (conflicts.length
      ? t('settings:shortcutConflict', { names: names(conflicts) })
      : t('settings:recorderHint'))}</small>
    <button type="button" className="small" disabled={!key || !!problem} onClick={() => onSave(key)}>{t('common:save')}</button>
    <button type="button" className="small" onClick={onCancel}>{t('common:cancel')}</button>
  </div>
}

export function ShortcutsSettings({ onError }: { onError: (message: string) => void }) {
  const keys = useShortcutKeys()
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<ShortcutId | null>(null)
  const [note, setNote] = useState('')
  const needle = query.trim().toLowerCase()
  const rows = SHORTCUT_IDS.map(id => ({ id, label: SHORTCUTS[id].label, key: keyOf(id, keys) }))
    .filter(row => !needle || row.label.toLowerCase().includes(needle) || (row.key && keyLabel(row.key).toLowerCase().includes(needle)))
  const save = (next: ShortcutKeys) => {
    setEditing(null)
    onError('')
    void saveKeys(next).catch(error => onError(errText(error)))
  }
  const assign = (id: ShortcutId, key: string | null | undefined) => {
    const value = key === undefined ? SHORTCUTS[id].key : key
    const lost = value ? conflictsOf(id, value, keys) : []
    setNote(lost.length ? t('settings:shortcutLost', { names: names(lost) }) : '')
    save(assignKey(id, key, keys))
  }
  const resetAll = async () => {
    if (!(await confirmDialog({ title: t('settings:resetShortcuts'), message: t('settings:resetShortcutsMessage'), confirmLabel: t('settings:reset') }))) return
    setNote('')
    save({})
  }
  return <div className="shortcuts-settings">
    <div className="card-row">
      <input type="search" aria-label={t('settings:findShortcut')} placeholder={t('settings:findShortcutHint')} value={query} onChange={event => setQuery(event.target.value)} />
      <button type="button" className="small" disabled={!Object.keys(keys).length} onClick={() => void resetAll()}>{t('settings:resetAll')}</button>
    </div>
    <p className="muted small-text">{t('settings:shortcutHint')}</p>
    {note && <p role="status" className="note-text">{note}</p>}
    <div className="shortcut-list">
      {rows.map(({ id, label, key }) => <div key={id} className="shortcut-row" onDoubleClick={event => { if (!(event.target as Element).closest('button')) setEditing(id) }}>
        <span className="shortcut-label">{label}</span>
        {editing === id ? <KeyRecorder id={id} keys={keys} onSave={next => assign(id, next)} onCancel={() => setEditing(null)} /> : <>
          {key ? <kbd>{keyLabel(key)}</kbd> : <span className="muted">{t('settings:none')}</span>}
          <span className="shortcut-actions">
            <button type="button" className="small" aria-label={t('settings:changeShortcut', { name: label })} onClick={() => setEditing(id)}>{t('settings:change')}</button>
            <button type="button" className="small" aria-label={t('settings:removeShortcut', { name: label })} disabled={!key} onClick={() => assign(id, null)}>{t('settings:removeKey')}</button>
            <button type="button" className="small" aria-label={t('settings:resetShortcut', { name: label })} disabled={keys[id] === undefined} title={t('settings:defaultShortcut', { key: keyLabel(SHORTCUTS[id].key) })} onClick={() => assign(id, undefined)}>{t('settings:defaultValue')}</button>
          </span>
        </>}
      </div>)}
      {!rows.length && <p className="muted" role="status">{t('settings:noShortcuts')}</p>}
    </div>
  </div>
}
