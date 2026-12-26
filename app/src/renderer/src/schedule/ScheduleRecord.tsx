import { useId, useRef } from 'react'
import type { Occurrence } from '@shared/schedule'
import { WEEKDAYS } from '@shared/schedule'

function recurrence(item: Occurrence): string {
  if (item.repeat === 'once') return ''
  if (item.repeat === 'daily') return '매일'
  const days = item.weekdays.map(day => WEEKDAYS[day]).join('·')
  if (item.repeat === 'weekly') return [item.interval === 2 ? '격주' : '매주', days].filter(Boolean).join(' ')
  if (item.monthRule === 'lastDay') return '매월 마지막 날'
  if (item.monthRule === 'lastWeekday') return '매월 마지막 평일'
  if (item.monthRule === 'lastWeek') return '매월 마지막 주' + (days ? ' ' + days : '')
  return '매월 ' + (item.monthDay ?? Number(item.date.slice(-2))) + '일'
}

function recordStatus(item: Occurrence): string {
  if (item.status === 'cancelled') return item.repeat === 'once' ? '취소됨' : '회차 취소됨'
  if (item.status === 'dropped') return '드롭됨'
  return item.completed ? '완료' : ''
}
const timeLabel = (item: Occurrence) => item.endTime ? `${item.time}–${item.endTime}` : item.time
const dateLabel = (item: Occurrence) => item.endDate && item.endDate !== item.date ? `${item.date} ~ ${item.endDate}` : item.date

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
  return [dateLabel(item) || '일정 미지정', timeLabel(item), recurrence(item), recordStatus(item)].filter(Boolean).join(' · ')
}

export function ScheduleRecord({ item, disabled, onSeparate, onMark, onChange, onCopy, onRemove, suggestCompletion }: {
  item: Occurrence; disabled: boolean
  onSeparate: (item: Occurrence) => void
  onMark?: (item: Occurrence, state: 'complete' | 'pending' | 'later' | 'cancelled') => void
  onChange?: (item: Occurrence) => void; onCopy?: (item: Occurrence) => void
  onRemove?: (item: Occurrence, action: 'drop' | 'delete') => void
  suggestCompletion?: boolean
}) {
  const menu = useId()
  const indicator = recordStatus(item)
  const inactive = item.status === 'cancelled' || item.status === 'dropped'
  const trigger = useRef<HTMLButtonElement>(null)
  return <div className={'schedule-record' + (inactive ? ' schedule-record-inactive' : '')}>
    {onMark && !inactive && <input type="checkbox" className="schedule-record-check" aria-label={item.title + ' 완료'} checked={item.completed}
      disabled={disabled} onChange={event => onMark(item, event.target.checked ? 'complete' : 'pending')} />}
    <div className="schedule-record-body">
      <div className="schedule-record-title"><button className="schedule-title-button" title={item.title} onClick={() => onSeparate(item)}>{item.title}</button>
        {item.daysRemaining !== undefined && <span className="schedule-days-remaining">D-{item.daysRemaining}</span>}
        {!!item.overlaps?.length && <span className="schedule-overlap" title={item.overlaps.join(', ')}>일정 겹침</span>}
        {item.date && !inactive && (item.notifications === false
          ? <span title="알림 꺼짐" role="img" aria-label="알림 꺼짐">🔕</span>
          : <span title="알림 켜짐" role="img" aria-label="알림 켜짐">🔔</span>)}
        {indicator && (inactive || !onMark) && <span className="schedule-count">{indicator}</span>}</div>
      {item.notes && <details className="schedule-record-notes"><summary>내용</summary><p>{item.notes}</p></details>}
      {item.date && <small className="muted">{[dateLabel(item), timeLabel(item), recurrence(item)].filter(Boolean).join(' · ')}</small>}
      {suggestCompletion && onMark && <div className="schedule-actions"><small>완료하셨나요?</small><button className="small" disabled={disabled} onClick={() => onMark(item, 'later')}>아직</button></div>}
    </div>
    <button ref={trigger} className="icon-btn" popoverTarget={menu} aria-label={item.title + ' 메뉴'}>⋯</button>
    <div id={menu} popover="auto" className="schedule-menu" onToggle={event => positionSchedulePopover(event.currentTarget, trigger.current)}>
      <button className="small" popoverTarget={menu} popoverTargetAction="hide" onClick={() => onSeparate(item)}>자세히 보기</button>
      {!inactive && onChange && <button className="small" popoverTarget={menu} popoverTargetAction="hide" onClick={() => onChange(item)}>수정</button>}
      {onCopy && <button className="small" popoverTarget={menu} popoverTargetAction="hide" onClick={() => onCopy(item)}>다시 추가</button>}
      {!inactive && onMark && <button className="small" popoverTarget={menu} popoverTargetAction="hide"
        onClick={() => onMark(item, 'cancelled')}>{item.repeat === 'once' ? '일정 취소' : '회차 취소'}</button>}
      {!inactive && onRemove && <button className="small" popoverTarget={menu} popoverTargetAction="hide" onClick={() => onRemove(item, 'drop')}>드롭하기</button>}
      {onRemove && <button className="small" popoverTarget={menu} popoverTargetAction="hide" onClick={() => onRemove(item, 'delete')}>삭제</button>}
    </div>
  </div>
}
