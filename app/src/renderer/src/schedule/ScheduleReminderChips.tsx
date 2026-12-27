import { t } from '../../../shared/i18n'
import { useState } from 'react'
import { reminderLabel, reminderOptions, validScheduleTime, type ScheduleReminder } from '@shared/schedule'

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
    <span>{t('schedule:alert')}</span>
    <div className="schedule-reminder-chips">
      {reminders.map((reminder, index) => <span className="schedule-reminder-chip" key={index}>
        <button type="button" onClick={() => edit(index)}>{reminderLabel(reminder)}</button>
        <button type="button" aria-label={t('schedule:removeAlert', { label: reminderLabel(reminder) })} onClick={() => {
          onChange(reminders.filter((_, i) => i !== index)); setEditor(undefined)
        }}>×</button>
      </span>)}
      {!editor && <button type="button" className="small" onClick={() => edit(reminders.length)}>{t('schedule:addAlert')}</button>}
    </div>
    {reminder && 'kind' in reminder && <div className="schedule-reminder-editor schedule-time-reminder-editor">
      <select aria-label={t('schedule:alertType')} value={reminder.kind} onChange={e => update({ kind: e.target.value as 'before' | 'repeat', minutes: reminder.minutes || 10 })}>
        <option value="before">{t('schedule:advance')}</option><option value="repeat">{t('schedule:again')}</option>
      </select>
      <select aria-label={t('schedule:interval')} value={reminder.minutes} onChange={e => update({ ...reminder, minutes: Number(e.target.value) })}>
        {!reminderOptions().some(([minutes]) => minutes === reminder.minutes) && <option value={reminder.minutes}>{reminderLabel(reminder)}</option>}
        {reminderOptions().filter(([minutes]) => reminder.kind === 'before' || minutes > 0).map(([minutes]) => <option key={minutes} value={minutes}>{reminderLabel({ ...reminder, minutes })}</option>)}
      </select>
      <button type="button" className="small" disabled={!!duplicate} onClick={confirm}>{t('common:apply')}</button>
      <button type="button" className="small" aria-label={t('schedule:cancelEdit')} onClick={() => setEditor(undefined)}>×</button>
    </div>}
    {reminder && !('kind' in reminder) && <div className="schedule-reminder-editor">
      <select aria-label={t('schedule:basis')} value={reminder.basis} onChange={e => update({ ...reminder, basis: e.target.value as 'start' | 'end' })}>
        <option value="start">{t('schedule:startDate')}</option><option value="end">{t('schedule:endDate')}</option>
      </select>
      <label><input type="number" min={0} step={1} aria-label={t('schedule:daysBefore')} value={Number.isNaN(reminder.daysBefore) ? '' : reminder.daysBefore}
        onChange={e => update({ ...reminder, daysBefore: e.target.valueAsNumber })} />{t('schedule:daysBeforeSuffix')}</label>
      <input aria-label={t('schedule:alertTime')} placeholder={t('schedule:timeFormat')} value={reminder.time} onChange={e => update({ ...reminder, time: e.target.value })} />
      <button type="button" className="small" disabled={!!duplicate || !Number.isSafeInteger(reminder.daysBefore) || reminder.daysBefore < 0 || !validScheduleTime(reminder.time)} onClick={confirm}>{t('common:apply')}</button>
      <button type="button" className="small" aria-label={t('schedule:cancelEdit')} onClick={() => setEditor(undefined)}>×</button>
    </div>}
  </div>
}
