import { useSchedulePanel } from './useSchedulePanel'
import { t } from '../../../shared/i18n'
import { formatDate, formatMonth } from '../../../shared/i18n/format'
import { useEffect, useId, useRef, useState } from 'react'
import type { Occurrence, ScheduleInput } from '@shared/schedule'
import { SCHEDULE_PREVIEW_DAYS } from '@shared/schedule'
import { localDay, shiftDay } from '@shared/scheduleDate'
import { api, errText } from '../api'
import { SidebarIcon } from '../components/SidebarIcon'
import { useScheduleHolidays } from './useScheduleHolidays'
import { ScheduleDialog, ScheduleEditor, ScheduleRemoval } from './ScheduleDialog'
import { ScheduleCalendar } from './ScheduleCalendar'
import { ScheduleHeading } from './ScheduleHeading'
import { positionSchedulePopover, ScheduleRecord } from './ScheduleRecord'

const sectionLabels = () => ({ selected: t('schedule:selected'), ongoing: t('schedule:ongoing'), upcoming: t('schedule:upcoming'), tasks: t('schedule:tasks'), past: t('schedule:incomplete') })
type Section = keyof ReturnType<typeof sectionLabels>
const defaults: Section[] = ['selected', 'ongoing', 'upcoming', 'tasks', 'past']
const layoutKey = 'hanul.schedule.layout'
type Layout = { order?: Section[]; main?: Record<string, boolean>; mini?: Record<string, boolean>; mainRows?: Partial<Record<Section, boolean>>; miniRows?: Partial<Record<Section, boolean>> }
function readLayout(): Layout {
  try { return JSON.parse(localStorage.getItem(layoutKey) ?? '{}') ?? {} } catch { return {} }
}

export function SchedulePanel({ mini = false, onClose }: { mini?: boolean; onClose?: () => void }) {
  const sectionNames = sectionLabels()
  const today = localDay(Date.now())
  const mode = mini ? 'mini' : 'main'
  // 직접 고른 날짜·달만 기억하고, 고르지 않았으면 오늘을 따라간다(자정이 지나도).
  const [picked, setPicked] = useState<{ date?: string; month?: string }>({})
  const monthOf = (day: string) => day.slice(0, 7) + '-01'
  const date = picked.date ?? today
  const month = picked.month ?? monthOf(date)
  const show = (day: string, shown: string) => setPicked({ date: day === today ? undefined : day, month: day === today && shown === monthOf(today) ? undefined : shown })
  const holidays = useScheduleHolidays(Number(month.slice(0, 4)))
  const [layout, setLayout] = useState(readLayout)
  const [older, setOlder] = useState(false)
  const { data, error: readError } = useSchedulePanel(date, month, older)
  const [expanded, setExpanded] = useState<Partial<Record<Section, boolean>>>(() => readLayout()[mode + 'Rows' as 'mainRows' | 'miniRows'] ?? {})
  const [editor, setEditor] = useState<{ date: string; item?: Occurrence; editing?: boolean }>()
  const [confirm, setConfirm] = useState<{ item: Occurrence; action: 'drop' | 'delete' }>()
  const [search, setSearch] = useState<{ query: string; limit: number }>()
  const [results, setResults] = useState<Occurrence[]>([])
  const [orderDraft, setOrderDraft] = useState<Section[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [short, setShort] = useState(() => mini && window.innerHeight < 480)
  const [dragOver, setDragOver] = useState<{ section: Section; after: boolean }>()
  const [dragging, setDragging] = useState<Section>()
  const moving = useRef<Section | undefined>(undefined)
  const actions = useId()
  const overflow = useRef<HTMLButtonElement>(null)
  const order = [...new Set([...(layout.order ?? []).filter(key => defaults.includes(key)), ...defaults])]
  const query = search?.query, limit = search?.limit

  useEffect(() => {
    const resize = () => setShort(mini && window.innerHeight < 480)
    const storage = (event: StorageEvent) => { if (event.key === layoutKey) setLayout(readLayout()) }
    window.addEventListener('resize', resize)
    window.addEventListener('storage', storage)
    return () => { window.removeEventListener('resize', resize); window.removeEventListener('storage', storage) }
  }, [mini])
  useEffect(() => {
    if (query === undefined || limit === undefined) return
    let current = true, revision = 0
    function refresh() {
      const request = ++revision
      const offsets = Array.from({ length: Math.ceil((limit ?? 30) / 30) }, (_, i) => i * 30)
      void Promise.all(offsets.map(offset => api.invoke('schedule.search', query ?? '', offset))).then(pages => {
        if (current && request === revision) setResults(pages.flat())
      }).catch(reason => { if (current && request === revision) setError(errText(reason)) })
    }
    const off = api.onScheduleChanged(refresh)
    refresh()
    return () => { current = false; off() }
  }, [query, limit])

  function saveLayout(change: Partial<Layout>) {
    const next = { ...readLayout(), ...change }
    localStorage.setItem(layoutKey, JSON.stringify(next))
    setLayout(next)
  }
  function isOpen(key: string) {
    return layout[mode]?.[key] ?? (!mini || key === 'selected' || key === 'ongoing' || key === 'calendar' && !short)
  }
  function toggle(key: string) {
    saveLayout({ [mode]: { ...readLayout()[mode], [key]: !isOpen(key) } })
  }
  function moveMonth(step: number) {
    const value = new Date(month + 'T12:00')
    value.setMonth(value.getMonth() + step)
    show(date, localDay(value))
  }
  function relocate(items: Section[], source: Section, target: Section, after: boolean) {
    if (source === target) return items
    const rest = items.filter(key => key !== source)
    rest.splice(rest.indexOf(target) + Number(after), 0, source)
    return rest
  }
  async function run(work: () => Promise<unknown>, done?: () => void) {
    setError(''); setBusy(true)
    try { await work(); done?.() } catch (reason) { setError(errText(reason)) } finally { setBusy(false) }
  }
  function save(input: ScheduleInput) {
    void run(() => editor?.editing && editor.item
      ? api.invoke('schedule.change', editor.item.id, editor.item.date, input)
      : api.invoke('schedule.add', input), () => {
      if (input.date) show(input.date, monthOf(input.date))
      setEditor(undefined)
    })
  }
  function mark(item: Occurrence, state: 'complete' | 'pending' | 'later' | 'cancelled' | 'deleted') {
    void run(() => api.invoke('schedule.mark', item.id, item.date, state))
  }
  function openSearch() { setResults([]); setSearch({ query: '', limit: 30 }) }
  const openSeparate = (item: Occurrence) => { void run(() => api.invoke('schedule.openDetail', item.id, item.date)) }
  function renderRows(key: Section, items: Occurrence[]) {
    const limit = short && key === 'selected' ? 2 : 4
    const visible = expanded[key] ? items : items.slice(0, limit)
    return <>
      {visible.map(item => <ScheduleRecord key={item.id + ':' + item.date} item={item} disabled={busy} headingDate={key === 'selected' ? date : undefined}
        run={run} onSeparate={openSeparate} onMark={mark}
        onChange={row => setEditor({ date: row.date, item: row, editing: true })}
        onCopy={row => setEditor({ date: today, item: row })}
        onRemove={(row, action) => setConfirm({ item: row, action })}
        suggestCompletion={key === 'past' && data?.settings.notifications !== false && item.notifications !== false && item.status !== 'later' && (item.endDate ?? item.date) >= shiftDay(today, -7)} />)}
      {!items.length && <p className="muted">{t('schedule:empty')}</p>}
      {items.length > limit && <button className="small" onClick={() => (() => { const next = { ...expanded, [key]: !expanded[key] }; setExpanded(next); saveLayout({ [mini ? 'miniRows' : 'mainRows']: next }) })()}>
        {expanded[key] ? t('common:collapse') : t('schedule:remaining', { count: items.length - limit })}</button>}
    </>
  }
  const rows = { selected: (date === data?.today ? data.todayItems : data?.selected) ?? [], ongoing: data?.ongoing ?? [], upcoming: data?.upcoming ?? [], tasks: data?.unscheduled ?? [], past: data?.past ?? [] }
  const nextDate = rows.upcoming[0]?.date
  const monthDate = new Date(month + 'T12:00')
  const dayName = (day: string) => formatDate(new Date(day + 'T12:00'), { month: 'short', day: 'numeric' })
  const selectedWeekday = `(${formatDate(new Date(date + 'T12:00'), { weekday: 'short' })})`
  // 칸 제목은 "진한 이름 + 흐린 설명" 하나로 쓴다(ScheduleHeading)
  const headings: Record<Section, { name: string; detail?: string }> = {
    selected: { name: dayName(date), detail: date === data?.today ? `${selectedWeekday} ${t('schedule:today')}` : selectedWeekday },
    ongoing: { name: sectionNames.ongoing },
    upcoming: { name: sectionNames.upcoming, detail: nextDate && t('schedule:nextDate', { date: dayName(nextDate) }) },
    tasks: { name: sectionNames.tasks, detail: t('schedule:unscheduled') },
    past: { name: sectionNames.past }
  }
  return <section className="schedule-panel schedule-calendar-panel" aria-label={t('schedule:eventList')}>
    <header className="advanced-side-head"><h2>{t('common:schedule')}</h2><div className="schedule-header-actions">
      <button className="small schedule-wide-action" onClick={() => setOrderDraft(order)}>{t('schedule:reorder')}</button>
      <button className="small schedule-wide-action" onClick={openSearch}>{t('schedule:search')}</button>
      <button ref={overflow} className="icon-btn schedule-overflow" aria-label={t('schedule:menu')} popoverTarget={actions}><SidebarIcon name="more" /></button>
      <div popover="auto" id={actions} className="schedule-menu" onToggle={event => positionSchedulePopover(event.currentTarget, overflow.current)}>
        <button className="small" popoverTarget={actions} popoverTargetAction="hide" onClick={() => setOrderDraft(order)}>{t('schedule:reorder')}</button>
        <button className="small" popoverTarget={actions} popoverTargetAction="hide" onClick={openSearch}>{t('schedule:search')}</button>
      </div>
      <button className="side-add" aria-label={t('schedule:addEvent')} title={t('schedule:addEvent')} onClick={() => setEditor({ date: '' })}><SidebarIcon name="add" /><span>{t('schedule:addEventText')}</span></button>
      {onClose && <button className="icon-btn" aria-label={t('schedule:close')} onClick={onClose}>×</button>}
    </div></header>
    {(error || readError) && <p className="error-text" role="alert">{error || readError}</p>}
    <section className="schedule-section">
      <div className="schedule-section-head">
        <button className="schedule-disclosure" aria-expanded={isOpen('calendar')} onClick={() => toggle('calendar')}>
          <span className="schedule-bookmark">{t('schedule:calendar')}</span>
        </button>
        {isOpen('calendar') && <button className="small schedule-add-day" onClick={() => show(today, monthOf(today))}>{t('schedule:today')}</button>}
      </div>
      {isOpen('calendar') && <div className="schedule-box"><div className="schedule-calendar-header">
        <button className="small" aria-label={t('schedule:previousMonth')} onClick={() => moveMonth(-1)}>‹</button>
        <strong>{formatMonth(monthDate)}</strong>
        <button className="small" aria-label={t('schedule:nextMonth')} onClick={() => moveMonth(1)}>›</button>
      </div><ScheduleCalendar month={month} date={date} today={today} holidays={holidays} data={data} onDate={day => show(day, month)} /></div>}
    </section>
    {data && order.filter(key => key === 'upcoming' ? data?.settings.showUpcoming !== false : key === 'past' ? data?.settings.showPast !== false : true).map(key => <section key={key} className={'schedule-section schedule-section-' + key + (dragOver?.section === key ? dragOver.after ? ' drop-after' : ' drop-before' : '')}
      onDragOver={event => {
        if (!moving.current || moving.current === key) return
        event.preventDefault()
        const box = event.currentTarget.getBoundingClientRect()
        setDragOver({ section: key, after: event.clientY > box.top + box.height / 2 })
      }} onDrop={event => {
        event.preventDefault()
        if (moving.current && dragOver) saveLayout({ order: relocate(order, moving.current, key, dragOver.after) })
        moving.current = undefined; setDragOver(undefined)
      }}>
      <div className="schedule-section-head" data-dragging={!orderDraft && dragging === key ? true : undefined} draggable onDragStart={event => { moving.current = key; setDragging(key); event.dataTransfer.setData('text/plain', key) }}
        onDragEnd={() => { moving.current = undefined; setDragOver(undefined); setDragging(undefined) }}>
        <button className="schedule-disclosure" aria-expanded={isOpen(key)} onClick={() => toggle(key)}>
          <ScheduleHeading {...headings[key]} open={isOpen(key)} count={key === 'upcoming' ? undefined : t('schedule:count', { count: rows[key].length })} />
        </button>
        {key === 'selected' && isOpen(key) && <button className="small schedule-add-day" aria-label={t('schedule:addDay')} title={t('schedule:addDay')} onClick={() => setEditor({ date })}>＋<span>{t('schedule:addDayText')}</span></button>}
      </div>
      {isOpen(key) && <div className="schedule-box">{key === 'selected' && holidays[date] && <p className="schedule-holiday-name">{holidays[date]}</p>}{renderRows(key, rows[key])}
        {key === 'past' && !!data?.olderPending && <button className="small" onClick={() => setOlder(!older)}>{older ? t('schedule:recent', { count: data.settings.pastDays ?? SCHEDULE_PREVIEW_DAYS }) : t('schedule:showAll')}</button>}</div>}
    </section>)}
    {editor && data && <ScheduleEditor {...editor} settings={data.settings} busy={busy} error={error}
      onSave={save} onClose={() => setEditor(undefined)} />}
    {search && <ScheduleDialog title={t('schedule:search')} onClose={() => setSearch(undefined)}>
      <label>{t('schedule:searchLabel')}<input type="search" autoFocus value={search.query} onChange={e => setSearch({ query: e.target.value, limit: 30 })} /></label>
      {results.map(item => <ScheduleRecord key={item.id + ':' + item.date + ':' + item.status} item={item} disabled={busy}
        run={run} onSeparate={openSeparate} onMark={mark}
        onChange={row => setEditor({ date: row.date, item: row, editing: true })}
        onRemove={(row, action) => setConfirm({ item: row, action })} />)}
      {!results.length && <p className="muted">{t('schedule:noResults')}</p>}
      {results.length >= search.limit && <button className="small" onClick={() => setSearch({ ...search, limit: search.limit + 30 })}>{t('schedule:more')}</button>}
    </ScheduleDialog>}
    {confirm && <ScheduleRemoval {...confirm} busy={busy} onClose={() => setConfirm(undefined)}
      run={work => void run(work, () => setConfirm(undefined))} />}
    {orderDraft && <ScheduleDialog title={t('schedule:order')} onClose={() => setOrderDraft(undefined)}>
      <p className="muted">{t('schedule:drag')}</p>
      {orderDraft.map((key, index) => <div key={key} className="schedule-order-row" onDragOver={event => event.preventDefault()} onDrop={event => {
        event.preventDefault()
        const source = event.dataTransfer.getData('text/plain') as Section
        if (orderDraft.includes(source)) setOrderDraft(relocate(orderDraft, source, key, orderDraft.indexOf(source) < index))
      }}>
        <span draggable className="schedule-order-grip" data-dragging={dragging === key ? true : undefined} onDragEnd={() => setDragging(undefined)}
          onDragStart={event => { setDragging(key); event.dataTransfer.setData('text/plain', key) }}>⠿</span>
        <span>{sectionNames[key]}</span>
        <button className="small" disabled={!index} aria-label={t('schedule:moveUp', { section: sectionNames[key] })} onClick={() => setOrderDraft(relocate(orderDraft, key, orderDraft[index - 1], false))}>↑</button>
        <button className="small" disabled={index === orderDraft.length - 1} aria-label={t('schedule:moveDown', { section: sectionNames[key] })} onClick={() => setOrderDraft(relocate(orderDraft, key, orderDraft[index + 1], true))}>↓</button>
      </div>)}
      <div className="schedule-actions"><button className="small" onClick={() => setOrderDraft(defaults)}>{t('schedule:defaultOrder')}</button>
        <button className="small primary" onClick={() => { saveLayout({ order: orderDraft }); setOrderDraft(undefined) }}>{t('common:save')}</button></div>
    </ScheduleDialog>}
  </section>
}
