import { useId, useRef, useState } from 'react'
import { localDay, validDay } from '@shared/scheduleDate'
import { useScheduleHolidays } from './useScheduleHolidays'
import { positionSchedulePopover } from './ScheduleRecord'
import { validScheduleTime, WEEKDAYS } from '../../../shared/schedule'

export function ScheduleDateTime({ label, optional, date, time, dateDisabled, timeDisabled, onDate, onTime }: {
  label: string; optional?: boolean; date: string; time: string; dateDisabled?: boolean; timeDisabled?: boolean
  onDate: (value: string) => void; onTime: (value: string) => void
}) {
  const dateId = useId(), timeId = useId()
  const dateButton = useRef<HTMLButtonElement>(null), timeButton = useRef<HTMLButtonElement>(null)
  const [calendarOpen, setCalendarOpen] = useState(false)
  const today = localDay(Date.now())
  const [month, setMonth] = useState(() => new Date((validDay(date) ? date : today) + 'T12:00'))
  const [hour, setHour] = useState('09'), [minute, setMinute] = useState('00')
  const year = month.getFullYear(), index = month.getMonth()
  const holidays = useScheduleHolidays(year, calendarOpen)
  const first = new Date(year, index, 1).getDay()
  const count = new Date(year, index + 1, 0).getDate()
  const number = (value: number) => String(value).padStart(2, '0')
  return <div className="schedule-date-time">
    <span>{label}{optional && <small className="muted"> (선택)</small>}</span>
    <div className="schedule-picker-field"><input aria-label={label + ' 날짜'} placeholder={optional ? '연-월-일' : today} value={date} disabled={dateDisabled}
      onChange={event => onDate(event.target.value)} pattern="[0-9]{4}-[0-9]{2}-[0-9]{2}" />
      {date && <button type="button" className="small schedule-clear" aria-label={label + ' 날짜 지우기'} disabled={dateDisabled} onClick={() => onDate('')}>×</button>}
      <button type="button" ref={dateButton} className="small" aria-label={label + ' 달력'} popoverTarget={dateId} disabled={dateDisabled}
        onClick={() => { setMonth(new Date((validDay(date) ? date : today) + 'T12:00')) }}>▦</button></div>
    <div className="schedule-picker-field"><input aria-label={label + ' 시간'} placeholder="시:분" value={time}
      disabled={timeDisabled} onChange={event => onTime(event.target.value)} pattern="([01][0-9]|2[0-3]):[0-5][0-9]" />
      {time && <button type="button" className="small schedule-clear" aria-label={label + ' 시간 지우기'} disabled={timeDisabled} onClick={() => onTime('')}>×</button>}
      <button type="button" ref={timeButton} className="small" aria-label={label + ' 시간 선택'} popoverTarget={timeId} disabled={timeDisabled}
        onClick={() => { const [h, m] = (validScheduleTime(time) ? time : '09:00').split(':'); setHour(h); setMinute(m) }}>◷</button></div>
    <div id={dateId} popover="auto" className="schedule-picker-popover" onToggle={event => {
      setCalendarOpen(event.currentTarget.matches(':popover-open'))
      positionSchedulePopover(event.currentTarget, dateButton.current, 'field')
    }}>
      <div className="schedule-calendar-header">
        <button type="button" className="small" aria-label="이전 달" onClick={() => setMonth(new Date(year, index - 1, 1))}>‹</button>
        <strong>{year}년 {index + 1}월</strong>
        <button type="button" className="small" aria-label="다음 달" onClick={() => setMonth(new Date(year, index + 1, 1))}>›</button>
      </div>
      <div className="schedule-calendar-grid">
        {WEEKDAYS.map(day => <span key={day}>{day}</span>)}
        {Array.from({ length: first }, (_, i) => <span key={'blank' + i} />)}
        {Array.from({ length: count }, (_, i) => {
          const value = localDay(new Date(year, index, i + 1))
          const holiday = holidays[value]
          return <button key={value} type="button" className="small" aria-label={holiday ? value + ' · ' + holiday : value}
            title={holiday} data-holiday={holiday ? true : undefined} aria-current={value === today ? 'date' : undefined} aria-pressed={date === value}
            popoverTarget={dateId} popoverTargetAction="hide" onClick={() => onDate(value)}>{i + 1}</button>
        })}
      </div>
      <button type="button" className="small schedule-picker-today" popoverTarget={dateId} popoverTargetAction="hide" onClick={() => onDate(today)}>오늘</button>
    </div>
    <div id={timeId} popover="auto" className="schedule-picker-popover schedule-time-popover" onToggle={event => positionSchedulePopover(event.currentTarget, timeButton.current)}>
      <label>시<select value={hour} onChange={e => setHour(e.target.value)}>{Array.from({ length: 24 }, (_, i) => <option key={i}>{number(i)}</option>)}</select></label>
      <label>분<select value={minute} onChange={e => setMinute(e.target.value)}>{Array.from({ length: 60 }, (_, i) => <option key={i}>{number(i)}</option>)}</select></label>
      <button type="button" className="small" popoverTarget={timeId} popoverTargetAction="hide" onClick={() => onTime(hour + ':' + minute)}>적용</button>
    </div>
  </div>
}
