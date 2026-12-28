import { t } from '../../../shared/i18n'
import { formatNumber } from '../../../shared/i18n/format'
import { ScheduleDateTime } from './ScheduleDateTime'
import { ScheduleReminderChips } from './ScheduleReminderChips'
import { localDay, shiftDay, validDay } from '@shared/scheduleDate'
import { useEffect, useState } from 'react'
import { reminderOptions, weekdays as weekdayLabels, UNTIMED_REMINDER_TIME, validScheduleTime, defaultScheduleReminders, type MonthRule, type WeekendRule, type Occurrence, type Repeat, type ScheduleInput, type ScheduleReminder, type ScheduleSettings } from '@shared/schedule'
import { api, errText } from '../api'

export function ReminderSelect({ value, onChange, before }: {
  value: number | null; onChange: (value: number | null) => void; before?: number | null
}) {
  const options = reminderOptions().filter(([minutes]) => before == null || minutes < before)
  return <select value={value ?? ''} onChange={e => onChange(e.target.value === '' ? null : Number(e.target.value))}>
    <option value="">{t('schedule:off')}</option>
    {value !== null && !options.some(([minutes]) => minutes === value) && <option value={value}>{t('schedule:beforeMinutes', { minutes: formatNumber(value) })}</option>}
    {options.map(([minutes, label]) => <option key={minutes} value={minutes}>{label}</option>)}
  </select>
}

function defaultEnd(date: string, time: string) {
  if (!validDay(date) || !validScheduleTime(time)) return { date: '', time: '' }
  const hour = Number(time.slice(0, 2)) + 1
  return { date: hour === 24 ? shiftDay(date, 1) : date, time: String(hour % 24).padStart(2, '0') + time.slice(2) }
}

export function ScheduleForm({ today, copy, editing = false, settings, busy, onSave, onCancel }: {
  today: string; copy?: Occurrence; editing?: boolean; settings: ScheduleSettings; busy: boolean
  onSave: (input: ScheduleInput) => void; onCancel: () => void
}) {
  const actualToday = localDay(Date.now())
  const initialDate = editing ? copy?.date ?? '' : today
  const initialEndDate = copy?.endDate && copy.date && initialDate
    ? shiftDay(initialDate, Math.round((Date.parse(copy.endDate) - Date.parse(copy.date)) / 86400000)) : ''
  const [title, setTitle] = useState(copy?.title ?? '')
  const [notes, setNotes] = useState(copy?.notes ?? '')
  const [date, setDate] = useState(initialDate)
  const [time, setTime] = useState(copy?.time ?? '')
  const timed = !!time
  const [endDate, setEndDate] = useState(initialEndDate)
  const [endTime, setEndTime] = useState(copy?.endTime ?? '')
  const [customEnd, setCustomEnd] = useState(!!copy?.time)
  const [overlaps, setOverlaps] = useState<string[]>([])
  const [overlapError, setOverlapError] = useState('')
  const editingId = editing ? copy?.id : undefined
  const [repeat, setRepeat] = useState<Repeat>('once')
  const [weekdays, setWeekdays] = useState<number[] | null>(null)
  const [interval, setInterval] = useState(1)
  const [monthRule, setMonthRule] = useState<MonthRule>('date')
  const [selectedMonthDay, setMonthDay] = useState<number>()
  const [weekend, setWeekend] = useState<WeekendRule>('keep')
  const [selectedReminders, setReminders] = useState<ScheduleReminder[] | undefined>(copy?.date ? copy.reminders : undefined)
  const start = date || (repeat === 'once' ? '' : actualToday)
  const monthDay = selectedMonthDay ?? (Number((validDay(start) ? start : actualToday).slice(-2)) || 1)
  const autoEnd = defaultEnd(start, time)
  const finish = !start ? '' : timed && !customEnd && (!endDate || endDate === start) && autoEnd.date !== start ? autoEnd.date : endDate
  const finishTime = timed ? customEnd ? endTime : autoEnd.time : ''
  const invalidStart = !!start && !validDay(start) || timed && (!validDay(start) || !validScheduleTime(time))
  const invalidEnd = !!(finish && (!validDay(finish) || finish < start)
    || timed && finishTime && (!validScheduleTime(finishTime) || (finish || start) === start && finishTime <= time))
  const days = weekdays ?? (repeat === 'weekly' ? [new Date((start || actualToday) + 'T00:00:00Z').getUTCDay()].filter(Number.isFinite) : [])
  const selectedDays = days.join(',')
  const morning = [...(settings.summaryTimes ?? [])].sort()[0] ?? UNTIMED_REMINDER_TIME
  const period = finish ? finish > start : repeat === 'monthly' && monthRule === 'lastWeek' && !days.length
  const reminderKind = !start ? 'none' : timed ? 'timed' : period ? 'period' : 'day'
  const [previousReminderKind, setPreviousReminderKind] = useState(reminderKind)
  if (previousReminderKind !== reminderKind) {
    setPreviousReminderKind(reminderKind)
    setReminders(undefined)
  }
  const reminders = selectedReminders ?? defaultScheduleReminders(start, timed, period, settings)
  useEffect(() => {
    setOverlaps([])
    setOverlapError('')
    if (!timed || invalidStart || invalidEnd) return
    let active = true
    const timer = setTimeout(() => {
      const repetition = { repeat, weekdays: selectedDays ? selectedDays.split(',').map(Number) : [],
        interval, monthRule, monthDay, weekend, endDate: finish || undefined }
      void api.invoke('schedule.overlaps', start, time, finishTime, editingId, repetition)
        .then(value => { if (active) setOverlaps(value) })
        .catch(error => { if (active) setOverlapError(errText(error)) })
    }, 200)
    return () => { active = false; clearTimeout(timer) }
  }, [start, timed, time, finishTime, finish, editingId, invalidStart, invalidEnd, repeat, selectedDays, interval, monthRule, monthDay, weekend])
  return <form className="schedule-form" onSubmit={e => {
    e.preventDefault()
    if (invalidStart || invalidEnd) return
    onSave({ title, notes, date: start, time: timed ? time : null, endDate: finish || undefined,
      endTime: timed ? finishTime || null : null, repeat, weekdays: days, interval, monthRule, monthDay, weekend,
      reminders })
  }}>
    <fieldset disabled={busy}>
      <label className="schedule-title-field">{t('schedule:title')}<input autoFocus value={title} maxLength={200} required onChange={e => setTitle(e.target.value)} /></label>
      <div className="schedule-when">
        <ScheduleDateTime label={t('schedule:start')} date={date} time={time} timeDisabled={!start}
          onDate={value => {
            setDate(value)
            if (!value && repeat === 'once') { setTime(''); setEndDate(''); setEndTime(''); setCustomEnd(false) }
          }} onTime={value => {
            setTime(value)
            if (!value) { setEndTime(''); setCustomEnd(false) }
          }} />
        <ScheduleDateTime label={t('schedule:end')} optional date={finish} time={finishTime} dateDisabled={!start} timeDisabled={!timed}
          onDate={value => { setEndDate(value); if (timed) { setEndTime(finishTime); setCustomEnd(true) } }}
          onTime={value => { setEndTime(value); if (value) setEndDate(finish); setCustomEnd(true) }} />
        <label className="schedule-inline-field">{t('schedule:repeat')}<select value={repeat === 'weekly' && interval === 2 ? 'biweekly' : repeat} onChange={e => {
          if (e.target.value === 'once' && !date) { setTime(''); setEndDate(''); setEndTime(''); setCustomEnd(false) }
          setInterval(e.target.value === 'biweekly' ? 2 : 1); setWeekdays(null); setRepeat(e.target.value === 'biweekly' ? 'weekly' : e.target.value as Repeat)
        }}>
          <option value="once">{t('schedule:none')}</option><option value="daily">{t('schedule:daily')}</option>
          <option value="weekly">{t('schedule:weekly')}</option><option value="biweekly">{t('schedule:biweekly')}</option><option value="monthly">{t('schedule:monthly')}</option>
        </select></label>
        {repeat === 'monthly' && <label className="schedule-inline-field">{t('schedule:monthlyRule')}<select value={monthRule} onChange={e => setMonthRule(e.target.value as MonthRule)}>
          <option value="date">{t('schedule:specificDate')}</option><option value="lastDay">{t('schedule:lastDay')}</option>
          <option value="lastWeekday">{t('schedule:lastWeekday')}</option><option value="lastWeek">{t('schedule:lastWeek')}</option>
        </select></label>}
        {repeat === 'monthly' && monthRule === 'date' && <label className="schedule-inline-field">{t('schedule:dayOfMonth')}<select value={monthDay} onChange={e => setMonthDay(Number(e.target.value))}>
          {Array.from({ length: 31 }, (_, index) => <option key={index} value={index + 1}>{t('schedule:dayOption', { day: formatNumber(index + 1) })}</option>)}
        </select></label>}
        {repeat === 'monthly' && monthRule === 'lastWeek' && <small>{t('schedule:lastWeekHint')}</small>}
        {(repeat === 'weekly' || repeat === 'monthly' && monthRule === 'lastWeek') && <div className="schedule-week" role="group" aria-label={t('schedule:repeatDays')}>
          {weekdayLabels().map((day, index) => <label key={day}><input type="checkbox" checked={days.includes(index)}
            onChange={e => setWeekdays(e.target.checked ? [...days, index] : days.filter(day => day !== index))} />{day}</label>)}
        </div>}
        {repeat !== 'once' && <label className="schedule-inline-field">{t('schedule:weekend')}<select value={weekend} onChange={e => setWeekend(e.target.value as WeekendRule)}>
          <option value="keep">{t('schedule:keep')}</option><option value="skip">{t('schedule:skip')}</option>
          <option value="previous">{t('schedule:previousWeekday')}</option><option value="next">{t('schedule:nextWeekday')}</option>
        </select></label>}
        {invalidEnd && <p role="alert" className="error-text">{t('schedule:invalidEnd')}</p>}
        {!!overlaps.length && <p role="status" className="schedule-overlap">{t('schedule:conflict')}{overlaps.join(', ')}</p>}
        {overlapError && <p role="alert" className="error-text">{overlapError}</p>}
      </div>
      {start && <ScheduleReminderChips key={reminderKind} reminders={reminders} timed={timed} morning={morning} onChange={setReminders} />}
      <label className="schedule-title-field schedule-content-field">{t('schedule:content')}<span className="schedule-notes"><textarea placeholder={t('messenger:example')} value={notes} maxLength={20000} onChange={e => setNotes(e.target.value)} />
        {!notes && <small className="muted">{t('messenger:exampleHint')}</small>}</span></label>
    </fieldset>
    <div className="schedule-actions"><button type="button" className="small" onClick={onCancel}>{t('common:cancel')}</button>
      <button className="small primary" disabled={busy || invalidStart || invalidEnd || !title.trim() || repeat === 'weekly' && !days.length}>{t('common:save')}</button></div>
  </form>
}
