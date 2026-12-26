import { useEffect, useId, useRef, useState } from 'react'
import type { Occurrence, ScheduleInput, SchedulePanelView } from '@shared/schedule'
import { SCHEDULE_PREVIEW_DAYS } from '@shared/schedule'
import { localDay, shiftDay } from '@shared/scheduleDate'
import { api, errText } from '../api'
import { useScheduleHolidays } from './useScheduleHolidays'
import { ScheduleDialog, ScheduleEditor, ScheduleRemoval } from './ScheduleDialog'
import { ScheduleCalendar } from './ScheduleCalendar'
import { positionSchedulePopover, ScheduleRecord } from './ScheduleRecord'

const sectionNames = { selected: '선택한 날짜 일정', ongoing: '진행 중', upcoming: '예정 일정', tasks: '할 일 (일정 미지정)', past: '미완료 기록' }
type Section = keyof typeof sectionNames
const defaults: Section[] = ['selected', 'ongoing', 'upcoming', 'tasks', 'past']
const layoutKey = 'hanul.schedule.layout'
type Layout = { order?: Section[]; main?: Record<string, boolean>; mini?: Record<string, boolean>; mainRows?: Partial<Record<Section, boolean>>; miniRows?: Partial<Record<Section, boolean>> }
function readLayout(): Layout {
  try { return JSON.parse(localStorage.getItem(layoutKey) ?? '{}') ?? {} } catch { return {} }
}

export function SchedulePanel({ mini = false, onClose }: { mini?: boolean; onClose?: () => void }) {
  const today = localDay(Date.now())
  const mode = mini ? 'mini' : 'main'
  const [date, setDate] = useState(today)
  const [month, setMonth] = useState(today.slice(0, 7) + '-01')
  const holidays = useScheduleHolidays(Number(month.slice(0, 4)))
  const [layout, setLayout] = useState(readLayout)
  const [data, setData] = useState<SchedulePanelView>()
  const [older, setOlder] = useState(false)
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
    let current = true, revision = 0
    function refresh() {
      const request = ++revision
      void api.invoke('schedule.panel', date, month, older).then(value => {
        if (current && request === revision) setData(value)
      }).catch(reason => { if (current && request === revision) setError(errText(reason)) })
    }
    const off = api.onScheduleChanged(refresh)
    refresh()
    return () => { current = false; off() }
  }, [date, month, older])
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
    setMonth(localDay(value))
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
      if (input.date) { setDate(input.date); setMonth(input.date.slice(0, 7) + '-01') }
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
      {visible.map(item => <ScheduleRecord key={item.id + ':' + item.date} item={item} disabled={busy}
        onSeparate={openSeparate} onMark={mark}
        onChange={row => setEditor({ date: row.date, item: row, editing: true })}
        onCopy={row => setEditor({ date: today, item: row })}
        onRemove={(row, action) => setConfirm({ item: row, action })}
        suggestCompletion={key === 'past' && data?.settings.notifications !== false && item.notifications !== false && item.status !== 'later' && (item.endDate ?? item.date) >= shiftDay(today, -7)} />)}
      {!items.length && <p className="muted">표시할 항목이 없습니다.</p>}
      {items.length > limit && <button className="small" onClick={() => (() => { const next = { ...expanded, [key]: !expanded[key] }; setExpanded(next); saveLayout({ [mini ? 'miniRows' : 'mainRows']: next }) })()}>
        {expanded[key] ? '접기' : '나머지 ' + (items.length - limit) + '건 보기'}</button>}
    </>
  }
  const rows = { selected: data?.selected ?? [], ongoing: data?.ongoing ?? [], upcoming: data?.upcoming ?? [], tasks: data?.unscheduled ?? [], past: data?.past ?? [] }
  const monthDate = new Date(month + 'T12:00')
  const selectedDate = new Date(date + 'T12:00')
  const fullDate = new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' }).format(selectedDate)
  const compactDate = new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', weekday: 'short' }).format(selectedDate)
  return <section className="schedule-panel schedule-calendar-panel" aria-label="일정 목록">
    <header className="schedule-panel-header"><strong>일정</strong><div className="schedule-header-actions">
      <button className="small schedule-wide-action" onClick={() => setOrderDraft(order)}>순서 변경</button>
      <button className="small schedule-wide-action" onClick={openSearch}>기록 검색</button>
      <button ref={overflow} className="icon-btn schedule-overflow" aria-label="일정 메뉴" popoverTarget={actions}>⋯</button>
      <div popover="auto" id={actions} className="schedule-menu" onToggle={event => positionSchedulePopover(event.currentTarget, overflow.current)}>
        <button className="small" popoverTarget={actions} popoverTargetAction="hide" onClick={() => setOrderDraft(order)}>순서 변경</button>
        <button className="small" popoverTarget={actions} popoverTargetAction="hide" onClick={openSearch}>기록 검색</button>
      </div>
      <button className="small primary" aria-label="일정 추가" title="일정 추가" onClick={() => setEditor({ date: '' })}>＋<span> 일정 추가</span></button>
      {onClose && <button className="icon-btn" aria-label="일정 닫기" onClick={onClose}>×</button>}
    </div></header>
    {error && <p className="error-text" role="alert">{error}</p>}
    <section className="schedule-section">
      <button className="schedule-disclosure" aria-expanded={isOpen('calendar')} onClick={() => toggle('calendar')}>달력
        {!isOpen('calendar') && <span className="schedule-count">{compactDate}</span>}</button>
      {isOpen('calendar') && <><div className="schedule-calendar-header">
        <button className="small" aria-label="이전 달" onClick={() => moveMonth(-1)}>‹</button>
        <strong>{monthDate.getFullYear()}년 {monthDate.getMonth() + 1}월</strong>
        <button className="small" aria-label="다음 달" onClick={() => moveMonth(1)}>›</button>
        <button className="small" onClick={() => { setDate(today); setMonth(today.slice(0, 7) + '-01') }}>오늘</button>
      </div><ScheduleCalendar month={month} date={date} today={today} holidays={holidays} data={data} onDate={setDate} /></>}
    </section>
    {order.filter(key => key === 'upcoming' ? data?.settings.showUpcoming !== false : key === 'past' ? data?.settings.showPast !== false : true).map(key => <section key={key} className={'schedule-section schedule-section-' + key + (dragOver?.section === key ? dragOver.after ? ' drop-after' : ' drop-before' : '')}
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
        <button className="schedule-disclosure schedule-disclosure-icon" aria-label={sectionNames[key] + (isOpen(key) ? ' 접기' : ' 펼치기')}
          aria-expanded={isOpen(key)} onClick={() => toggle(key)} />
        {key === 'selected' ? <strong title={fullDate}><span className="schedule-date-full">{fullDate}</span><span className="schedule-date-compact">{compactDate}</span>
          {date === (data?.today ?? today) && ' · 오늘'}</strong> : <strong>{sectionNames[key]}</strong>}
        <span className="schedule-count">{key === 'past' && !older ? rows[key].length + (data?.olderPending ?? 0) : rows[key].length}건</span>
        {key === 'selected' && <button className="small schedule-add-day" aria-label="이 날짜에 추가" title="이 날짜에 추가" onClick={() => setEditor({ date })}>＋<span> 이 날짜에 추가</span></button>}
      </div>
      {isOpen(key) && <>{key === 'selected' && holidays[date] && <p className="schedule-holiday-name">{holidays[date]}</p>}{renderRows(key, rows[key])}
        {key === 'past' && !!data?.olderPending && <button className="small" onClick={() => setOlder(!older)}>{older ? '최근 ' + (data.settings.pastDays ?? SCHEDULE_PREVIEW_DAYS) + '일' : '전체 보기'}</button>}</>}
    </section>)}
    {editor && data && <ScheduleEditor {...editor} settings={data.settings} busy={busy} error={error}
      onSave={save} onClose={() => setEditor(undefined)} />}
    {search && <ScheduleDialog title="기록 검색" onClose={() => setSearch(undefined)}>
      <label>제목, 내용, 날짜 또는 상태<input type="search" autoFocus value={search.query} onChange={e => setSearch({ query: e.target.value, limit: 30 })} /></label>
      {results.map(item => <ScheduleRecord key={item.id + ':' + item.date + ':' + item.status} item={item} disabled={busy}
        onSeparate={openSeparate} onMark={mark}
        onChange={row => setEditor({ date: row.date, item: row, editing: true })}
        onRemove={(row, action) => setConfirm({ item: row, action })} />)}
      {!results.length && <p className="muted">검색 결과가 없습니다.</p>}
      {results.length >= search.limit && <button className="small" onClick={() => setSearch({ ...search, limit: search.limit + 30 })}>더 보기</button>}
    </ScheduleDialog>}
    {confirm && <ScheduleRemoval {...confirm} busy={busy} onClose={() => setConfirm(undefined)}
      run={work => void run(work, () => setConfirm(undefined))} />}
    {orderDraft && <ScheduleDialog title="표시 순서" onClose={() => setOrderDraft(undefined)}>
      <p className="muted">손잡이를 끌어 순서를 바꿉니다.</p>
      {orderDraft.map((key, index) => <div key={key} className="schedule-order-row" onDragOver={event => event.preventDefault()} onDrop={event => {
        event.preventDefault()
        const source = event.dataTransfer.getData('text/plain') as Section
        if (orderDraft.includes(source)) setOrderDraft(relocate(orderDraft, source, key, orderDraft.indexOf(source) < index))
      }}>
        <span draggable className="schedule-order-grip" data-dragging={dragging === key ? true : undefined} onDragEnd={() => setDragging(undefined)}
          onDragStart={event => { setDragging(key); event.dataTransfer.setData('text/plain', key) }}>⠿</span>
        <span>{sectionNames[key]}</span>
        <button className="small" disabled={!index} aria-label={sectionNames[key] + ' 위로'} onClick={() => setOrderDraft(relocate(orderDraft, key, orderDraft[index - 1], false))}>↑</button>
        <button className="small" disabled={index === orderDraft.length - 1} aria-label={sectionNames[key] + ' 아래로'} onClick={() => setOrderDraft(relocate(orderDraft, key, orderDraft[index + 1], true))}>↓</button>
      </div>)}
      <div className="schedule-actions"><button className="small" onClick={() => setOrderDraft(defaults)}>기본 순서</button>
        <button className="small primary" onClick={() => { saveLayout({ order: orderDraft }); setOrderDraft(undefined) }}>저장</button></div>
    </ScheduleDialog>}
  </section>
}
