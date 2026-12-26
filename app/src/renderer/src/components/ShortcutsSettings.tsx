// 설정 › 단축키: 찾기·바꾸기·없애기·기본값으로 되돌리기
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
    {key ? <kbd>{keyLabel(key)}</kbd> : <span>새 키를 누르세요</span>}
    <small className={problem || conflicts.length ? 'warn' : 'muted'}>{problem ?? (conflicts.length
      ? `${names(conflicts)}에서 쓰는 키입니다. 저장하면 그쪽 키는 없어집니다.`
      : 'Enter 저장 · Esc 취소')}</small>
    <button type="button" className="small" disabled={!key || !!problem} onClick={() => onSave(key)}>저장</button>
    <button type="button" className="small" onClick={onCancel}>취소</button>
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
    setNote(lost.length ? `${names(lost)}의 키를 없앴습니다.` : '')
    save(assignKey(id, key, keys))
  }
  const resetAll = async () => {
    if (!(await confirmDialog({ title: '단축키 되돌리기', message: '바꾼 단축키를 모두 기본값으로 되돌릴까요?', confirmLabel: '되돌리기' }))) return
    setNote('')
    save({})
  }
  return <div className="shortcuts-settings">
    <div className="card-row">
      <input type="search" aria-label="단축키 찾기" placeholder="기능 이름이나 키로 찾기" value={query} onChange={event => setQuery(event.target.value)} />
      <button type="button" className="small" disabled={!Object.keys(keys).length} onClick={() => void resetAll()}>모두 기본값으로</button>
    </div>
    <p className="muted small-text">바꾸려면 항목을 더블 클릭하세요. 복사·붙여넣기·방향키 같은 기본 조작은 바꿀 수 없습니다.</p>
    {note && <p role="status" className="note-text">{note}</p>}
    <div className="shortcut-list">
      {rows.map(({ id, label, key }) => <div key={id} className="shortcut-row" onDoubleClick={event => { if (!(event.target as Element).closest('button')) setEditing(id) }}>
        <span className="shortcut-label">{label}</span>
        {editing === id ? <KeyRecorder id={id} keys={keys} onSave={next => assign(id, next)} onCancel={() => setEditing(null)} /> : <>
          {key ? <kbd>{keyLabel(key)}</kbd> : <span className="muted">없음</span>}
          <span className="shortcut-actions">
            <button type="button" className="small" aria-label={`${label} 바꾸기`} onClick={() => setEditing(id)}>바꾸기</button>
            <button type="button" className="small" aria-label={`${label} 키 없애기`} disabled={!key} onClick={() => assign(id, null)}>없애기</button>
            <button type="button" className="small" aria-label={`${label} 기본값으로`} disabled={keys[id] === undefined} title={`기본값: ${keyLabel(SHORTCUTS[id].key)}`} onClick={() => assign(id, undefined)}>기본값</button>
          </span>
        </>}
      </div>)}
      {!rows.length && <p className="muted" role="status">일치하는 단축키가 없습니다.</p>}
    </div>
  </div>
}
