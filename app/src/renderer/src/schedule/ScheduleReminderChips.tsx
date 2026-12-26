import { useState } from 'react'
import { reminderLabel, REMINDER_OPTIONS, validScheduleTime, type ScheduleReminder } from '@shared/schedule'

export function ScheduleReminderChips({ reminders, timed, morning, onChange }: {
  reminders: ScheduleReminder[]; timed: boolean; morning: string; onChange: (reminders: ScheduleReminder[]) => void
}) {
  const [editor, setEditor] = useState<{ index: number; reminder: ScheduleReminder }>()
  function edit(index: number) {
    setEditor({ index, reminder: reminders[index] ?? (timed ? { kind: 'before', minutes: 10 } : { basis: 'start', daysBefore: 0, time: morning }) })
  }
  function update(reminder: ScheduleReminder) {
    setEditor(current => current && { ...current, reminder })
  }
  function confirm() {
    if (!editor) return
    const next = [...reminders]
    next[editor.index] = editor.reminder
    onChange(next)
    setEditor(undefined)
  }
  const reminder = editor?.reminder
  const duplicate = reminder && reminders.some((other, index) => index !== editor?.index &&
    (JSON.stringify(other) === JSON.stringify(reminder) || 'kind' in other && 'kind' in reminder && other.kind === 'repeat' && reminder.kind === 'repeat'))
  return <div className="schedule-reminders">
    <span>알림</span>
    <div className="schedule-reminder-chips">
      {reminders.map((reminder, index) => <span className="schedule-reminder-chip" key={index}>
        <button type="button" onClick={() => edit(index)}>{reminderLabel(reminder)}</button>
        <button type="button" aria-label={reminderLabel(reminder) + ' 삭제'} onClick={() => {
          onChange(reminders.filter((_, i) => i !== index)); setEditor(undefined)
        }}>×</button>
      </span>)}
      {!editor && <button type="button" className="small" onClick={() => edit(reminders.length)}>+ 알림 추가</button>}
    </div>
    {reminder && 'kind' in reminder && <div className="schedule-reminder-editor schedule-time-reminder-editor">
      <select aria-label="알림 종류" value={reminder.kind} onChange={e => update({ kind: e.target.value as 'before' | 'repeat', minutes: reminder.minutes || 10 })}>
        <option value="before">미리 알림</option><option value="repeat">다시 알림</option>
      </select>
      <select aria-label="알림 간격" value={reminder.minutes} onChange={e => update({ ...reminder, minutes: Number(e.target.value) })}>
        {!REMINDER_OPTIONS.some(([minutes]) => minutes === reminder.minutes) && <option value={reminder.minutes}>{reminderLabel(reminder)}</option>}
        {REMINDER_OPTIONS.filter(([minutes]) => reminder.kind === 'before' || minutes > 0).map(([minutes]) => <option key={minutes} value={minutes}>{reminderLabel({ ...reminder, minutes })}</option>)}
      </select>
      <button type="button" className="small" disabled={!!duplicate} onClick={confirm}>적용</button>
      <button type="button" className="small" aria-label="알림 편집 취소" onClick={() => setEditor(undefined)}>×</button>
    </div>}
    {reminder && !('kind' in reminder) && <div className="schedule-reminder-editor">
      <select aria-label="알림 기준일" value={reminder.basis} onChange={e => update({ ...reminder, basis: e.target.value as 'start' | 'end' })}>
        <option value="start">시작일</option><option value="end">종료일</option>
      </select>
      <label><input type="number" min={0} step={1} aria-label="며칠 전" value={Number.isNaN(reminder.daysBefore) ? '' : reminder.daysBefore}
        onChange={e => update({ ...reminder, daysBefore: e.target.valueAsNumber })} />일 전</label>
      <input aria-label="알림 시각" placeholder="시:분" value={reminder.time} onChange={e => update({ ...reminder, time: e.target.value })} />
      <button type="button" className="small" disabled={!!duplicate || !Number.isSafeInteger(reminder.daysBefore) || reminder.daysBefore < 0 || !validScheduleTime(reminder.time)} onClick={confirm}>적용</button>
      <button type="button" className="small" aria-label="알림 편집 취소" onClick={() => setEditor(undefined)}>×</button>
    </div>}
  </div>
}
