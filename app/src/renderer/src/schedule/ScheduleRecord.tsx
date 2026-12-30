import { overdue } from './work'
import { WorkActions } from './WorkActions'
import { t } from '../../../shared/i18n'
import { formatNumber, formatScheduleDate, formatScheduleTime } from '../../../shared/i18n/format'
import { Fragment, useId, useRef } from 'react'
import type { Occurrence } from '@shared/schedule'
import { weekdays } from '@shared/schedule'

function recurrence(item: Occurrence): string {
  if (item.repeat === 'once') return ''
  if (item.repeat === 'daily') return t('schedule:daily')
  const labels = weekdays()
  const days = item.weekdays.map(day => labels[day]).join('·')
  if (item.repeat === 'weekly') return [item.interval === 2 ? t('schedule:biweekly') : t('schedule:weekly'), days].filter(Boolean).join(' ')
  if (item.monthRule === 'lastDay') return t('schedule:monthlyLastDay')
  if (item.monthRule === 'lastWeekday') return t('schedule:monthlyLastWeekday')
  if (item.monthRule === 'lastWeek') return t('schedule:monthlyLastWeek') + (days ? ' ' + days : '')
  return t('schedule:monthlyDate', { day: formatNumber(item.monthDay ?? Number(item.date.slice(-2))) })
}

function recordStatus(item: Occurrence): string {
  if (item.status === 'cancelled') return item.repeat === 'once' ? t('schedule:cancelled') : t('schedule:cancelledOccurrence')
  if (item.status === 'dropped') return t('schedule:dropped')
  return item.completed ? t('common:done') : ''
}
const timeLabel = (item: Occurrence) => item.endTime ? `${formatScheduleTime(item.time ?? '')}–${formatScheduleTime(item.endTime)}` : formatScheduleTime(item.time ?? '')
const dates = (item: Occurrence) => (item.endDate && item.endDate !== item.date ? [item.date, item.endDate] : [item.date]).map(formatScheduleDate)
const dateLabel = (item: Occurrence) => dates(item).join(' ~ ')

/** 버튼 오른쪽 끝에 맞춘다. 'field'면 버튼이 든 입력칸의 왼쪽 끝에 맞춘다(달력이 칸 밖으로 튀어나오지 않게) */
export function positionSchedulePopover(menu: HTMLElement, button: HTMLButtonElement | null, align: 'button' | 'field' = 'button') {
  if (!button || !menu.matches(':popover-open')) return
  const anchor = button.getBoundingClientRect(), position = menu.getBoundingClientRect()
  const field = align === 'field' ? button.parentElement?.getBoundingClientRect() : undefined
  const left = field ? field.left : anchor.right - position.width
  menu.style.left = Math.max(6, Math.min(left, innerWidth - position.width - 6)) + 'px'
  menu.style.top = (anchor.bottom + position.height + 4 < innerHeight ? anchor.bottom + 3 : Math.max(6, anchor.top - position.height - 3)) + 'px'
}

export function scheduleRecordSummary(item: Occurrence): string {
  return [dateLabel(item) || t('schedule:unscheduled'), timeLabel(item), overdue(item), recurrence(item), recordStatus(item)].filter(Boolean).join(' · ')
}

export function ScheduleRecord({ run, item, disabled, onSeparate, onMark, onChange, onCopy, onRemove, suggestCompletion, headingDate }: {
  item: Occurrence; disabled: boolean; run: (work: () => Promise<void>) => void
  onSeparate: (item: Occurrence) => void
  onMark?: (item: Occurrence, state: 'complete' | 'pending' | 'later' | 'cancelled') => void
  onChange?: (item: Occurrence) => void; onCopy?: (item: Occurrence) => void
  onRemove?: (item: Occurrence, action: 'drop' | 'delete') => void
  suggestCompletion?: boolean
  /** 칸 제목에 적힌 날짜. 그날 하루 일정은 줄에 날짜를 다시 적지 않는다 */
  headingDate?: string
}) {
  const menu = useId()
  const indicator = recordStatus(item)
  const shownDates = !item.date || item.date === headingDate && (!item.endDate || item.endDate === item.date) ? [] : dates(item)
  const facts = [timeLabel(item), overdue(item), recurrence(item)].filter(Boolean).join(' · ')
  const inactive = item.status === 'cancelled' || item.status === 'dropped'
  const trigger = useRef<HTMLButtonElement>(null)
  return <div className={'schedule-record' + (inactive ? ' schedule-record-inactive' : '')}>
    {onMark && !inactive && <input type="checkbox" className="schedule-record-check" aria-label={t('schedule:doneLabel', { title: item.title })} checked={item.completed}
      disabled={disabled} onChange={event => onMark(item, event.target.checked ? 'complete' : 'pending')} />}
    <div className="schedule-record-body">
      <div className="schedule-record-title"><button className="schedule-title-button" title={item.title} onClick={() => onSeparate(item)}>{item.title}</button>
        {item.daysRemaining !== undefined && <span className="schedule-days-remaining">D-{formatNumber(item.daysRemaining)}</span>}
        {!!item.overlaps?.length && <span className="schedule-overlap" title={item.overlaps.join(', ')}>{t('schedule:overlap')}</span>}
        {item.date && !inactive && (item.notifications === false
          ? <span title={t('schedule:alertsOff')} role="img" aria-label={t('schedule:alertsOff')}>🔕</span>
          : <span title={t('schedule:alertsOn')} role="img" aria-label={t('schedule:alertsOn')}>🔔</span>)}
        {indicator && (inactive || !onMark) && <span className="schedule-count">{indicator}</span>}</div>
      {item.notes && <details className="schedule-record-notes"><summary>{t('schedule:content')}</summary><p>{item.notes}</p></details>}
      {(shownDates.length > 0 || facts) && <small className="muted">{shownDates.map((date, index) => <Fragment key={index}>{index > 0 && ' ~ '}<span className="schedule-record-date">{date}</span></Fragment>)}
        {shownDates.length > 0 && facts && ' · '}{facts}</small>}
      {suggestCompletion && onMark && <div className="schedule-actions"><small>{t('schedule:doneQuestion')}</small><button className="small" disabled={disabled} onClick={() => onMark(item, 'later')}>{t('common:notYet')}</button></div>}
    </div>
    {!inactive && !item.completed && onMark && onChange && <WorkActions item={item} disabled={disabled} run={run}
      part="main" complete={() => onMark(item, 'complete')} change={() => onChange(item)} />}
    <button ref={trigger} className="icon-btn" popoverTarget={menu} aria-label={t('common:menuFor', { name: item.title })}>⋯</button>
    <div id={menu} popover="auto" className="schedule-menu" onToggle={event => positionSchedulePopover(event.currentTarget, trigger.current)}>
      <button className="small" popoverTarget={menu} popoverTargetAction="hide" onClick={() => onSeparate(item)}>{t('common:details')}</button>
      {!inactive && onChange && <button className="small" popoverTarget={menu} popoverTargetAction="hide" onClick={() => onChange(item)}>{t('common:edit')}</button>}
      {onCopy && <button className="small" popoverTarget={menu} popoverTargetAction="hide" onClick={() => onCopy(item)}>{t('schedule:addAgain')}</button>}
      {!inactive && onMark && <button className="small" popoverTarget={menu} popoverTargetAction="hide"
        onClick={() => onMark(item, 'cancelled')}>{item.repeat === 'once' ? t('schedule:cancelEvent') : t('schedule:cancelOccurrence')}</button>}
      {!inactive && onRemove && <button className="small" popoverTarget={menu} popoverTargetAction="hide" onClick={() => onRemove(item, 'drop')}>{t('schedule:drop')}</button>}
      {onRemove && <button className="small" popoverTarget={menu} popoverTargetAction="hide" onClick={() => onRemove(item, 'delete')}>{t('common:delete')}</button>}
    </div>
  </div>
}
