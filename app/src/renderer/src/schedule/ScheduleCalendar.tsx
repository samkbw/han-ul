import { t } from '../../../shared/i18n'
import { formatNumber, formatScheduleDate } from '../../../shared/i18n/format'
import { weekdays, type SchedulePanelView } from '@shared/schedule'
import { shiftDay } from '@shared/scheduleDate'

export function ScheduleCalendar({ month, date, today, holidays, data, onDate }: {
  month: string; date: string; today: string; holidays: Record<string, string>; data?: SchedulePanelView; onDate: (day: string) => void
}) {
  const start = new Date(month + 'T12:00')
  const monthLength = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate()
  const monthEnd = shiftDay(month, monthLength - 1)
  const firstWeekday = start.getDay()
  const weekCount = Math.ceil((firstWeekday + monthLength) / 7)
  return <div className="schedule-month-grid">
    <div className="schedule-calendar-grid">{weekdays().map(day => <span key={day}>{day}</span>)}</div>
    {Array.from({ length: weekCount }, (_, week) => {
      const first = shiftDay(month, week * 7 - firstWeekday)
      const last = shiftDay(first, 6)
      const days = Array.from({ length: 7 }, (_, i) => shiftDay(first, i))
      const periods = (data?.periods ?? []).filter(item => item.endDate && item.endDate >= first && item.date <= last)
        .sort((a, b) => a.date.localeCompare(b.date, 'en'))
      const laneEnds: number[] = []
      return <div className="schedule-calendar-grid schedule-calendar-week" key={first}>
        {days.map(day => {
          if (day < month || day > monthEnd) return <span key={day} />
          const holiday = holidays[day]
          const overlap = data?.overlapDays.includes(day)
          const details = [holiday, overlap && t('schedule:overlap')].filter(Boolean).join(' · ')
          return <button key={day} className="small" aria-label={details ? formatScheduleDate(day) + ' · ' + details : formatScheduleDate(day)}
            title={details || undefined} data-holiday={holiday ? true : undefined} data-overlap={overlap || undefined} aria-current={day === today ? 'date' : undefined}
            aria-pressed={day === date} onClick={() => onDate(day)}>{formatNumber(Number(day.slice(-2)))}{data?.markedDays.includes(day) && <i />}</button>
        })}
        {periods.map(item => {
          const startDay = [item.date, first, month].sort().at(-1)!
          const endDay = [item.endDate!, last, monthEnd].sort()[0]
          const left = days.indexOf(startDay), right = days.indexOf(endDay)
          if (left < 0 || right < left) return null
          let lane = laneEnds.findIndex(end => end < left)
          if (lane === -1) lane = laneEnds.length
          laneEnds[lane] = right
          return <button type="button" key={item.id + ':' + item.date} className="schedule-period-bar" title={`${item.title} · ${formatScheduleDate(item.date)} ~ ${formatScheduleDate(item.endDate!)}`}
            data-completed={item.completed || undefined} style={{ gridColumn: `${left + 1} / ${right + 2}`, gridRow: lane + 2 }}
            onClick={() => onDate(startDay)}>{item.title}</button>
        })}
      </div>
    })}
  </div>
}
