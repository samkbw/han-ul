import { ScheduleDateTime } from './ScheduleDateTime'
import { ScheduleReminderChips } from './ScheduleReminderChips'
import { localDay, shiftDay, validDay } from '@shared/scheduleDate'
import { useEffect, useState } from 'react'
import { REMINDER_OPTIONS, WEEKDAYS, UNTIMED_REMINDER_TIME, validScheduleTime, defaultScheduleReminders, type MonthRule, type WeekendRule, type Occurrence, type Repeat, type ScheduleInput, type ScheduleReminder, type ScheduleSettings } from '@shared/schedule'
import { api, errText } from '../api'

export function ReminderSelect({ value, onChange, before }: {
  value: number | null; onChange: (value: number | null) => void; before?: number | null
}) {
  const options = REMINDER_OPTIONS.filter(([minutes]) => before == null || minutes < before)
  return <select value={value ?? ''} onChange={e => onChange(e.target.value === '' ? null : Number(e.target.value))}>
    <option value="">끄기</option>
    {value !== null && !options.some(([minutes]) => minutes === value) && <option value={value}>{value}분 전</option>}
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
      <label className="schedule-title-field">제목<input autoFocus value={title} maxLength={200} required onChange={e => setTitle(e.target.value)} /></label>
      <div className="schedule-when">
        <ScheduleDateTime label="시작" date={date} time={time} timeDisabled={!start}
          onDate={value => {
            setDate(value)
            if (!value && repeat === 'once') { setTime(''); setEndDate(''); setEndTime(''); setCustomEnd(false) }
          }} onTime={value => {
            setTime(value)
            if (!value) { setEndTime(''); setCustomEnd(false) }
          }} />
        <ScheduleDateTime label="종료" optional date={finish} time={finishTime} dateDisabled={!start} timeDisabled={!timed}
          onDate={value => { setEndDate(value); if (timed) { setEndTime(finishTime); setCustomEnd(true) } }}
          onTime={value => { setEndTime(value); if (value) setEndDate(finish); setCustomEnd(true) }} />
        <label className="schedule-inline-field">반복<select value={repeat === 'weekly' && interval === 2 ? 'biweekly' : repeat} onChange={e => {
          if (e.target.value === 'once' && !date) { setTime(''); setEndDate(''); setEndTime(''); setCustomEnd(false) }
          setInterval(e.target.value === 'biweekly' ? 2 : 1); setWeekdays(null); setRepeat(e.target.value === 'biweekly' ? 'weekly' : e.target.value as Repeat)
        }}>
          <option value="once">없음</option><option value="daily">매일</option>
          <option value="weekly">매주</option><option value="biweekly">격주</option><option value="monthly">매월</option>
        </select></label>
        {repeat === 'monthly' && <label className="schedule-inline-field">매월 반복 기준<select value={monthRule} onChange={e => setMonthRule(e.target.value as MonthRule)}>
          <option value="date">날짜 지정</option><option value="lastDay">마지막 날</option>
          <option value="lastWeekday">마지막 평일</option><option value="lastWeek">마지막 주</option>
        </select></label>}
        {repeat === 'monthly' && monthRule === 'date' && <label className="schedule-inline-field">매월 며칠<select value={monthDay} onChange={e => setMonthDay(Number(e.target.value))}>
          {Array.from({ length: 31 }, (_, index) => <option key={index} value={index + 1}>{index + 1}일</option>)}
        </select></label>}
        {repeat === 'monthly' && monthRule === 'lastWeek' && <small>이달의 마지막 날이 들어 있는 주입니다. 요일을 비우면 주 전체에 표시됩니다.</small>}
        {(repeat === 'weekly' || repeat === 'monthly' && monthRule === 'lastWeek') && <div className="schedule-week" role="group" aria-label="반복 요일">
          {WEEKDAYS.map((day, index) => <label key={day}><input type="checkbox" checked={days.includes(index)}
            onChange={e => setWeekdays(e.target.checked ? [...days, index] : days.filter(day => day !== index))} />{day}</label>)}
        </div>}
        {repeat !== 'once' && <label className="schedule-inline-field">반복 날짜가 주말이면<select value={weekend} onChange={e => setWeekend(e.target.value as WeekendRule)}>
          <option value="keep">그대로</option><option value="skip">건너뛰기</option>
          <option value="previous">앞 평일로</option><option value="next">다음 평일로</option>
        </select></label>}
        {invalidEnd && <p role="alert" className="error-text">종료 날짜·시간은 시작보다 뒤여야 합니다.</p>}
        {!!overlaps.length && <p role="status" className="schedule-overlap">일정 겹침 · {overlaps.join(', ')}</p>}
        {overlapError && <p role="alert" className="error-text">{overlapError}</p>}
      </div>
      {start && <ScheduleReminderChips key={reminderKind} reminders={reminders} timed={timed} morning={morning} onChange={setReminders} />}
      <label className="schedule-title-field schedule-content-field">내용<textarea value={notes} maxLength={20000} onChange={e => setNotes(e.target.value)} /></label>
    </fieldset>
    <div className="schedule-actions"><button type="button" className="small" onClick={onCancel}>취소</button>
      <button className="small primary" disabled={busy || invalidStart || invalidEnd || !title.trim() || repeat === 'weekly' && !days.length}>저장</button></div>
  </form>
}
