import './helpers/i18n'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import type { WorkerViewTask } from '../src/shared/ipc-types'
import { t } from '../src/shared/i18n'

const component = (name: string) => readFileSync(new URL(`../src/renderer/src/components/${name}.tsx`, import.meta.url), 'utf8').replaceAll('\r\n', '\n')

function mockHooks() {
  type Effect = () => void | (() => void)
  const slots: unknown[] = []
  const pending: (() => void)[] = []
  let index = 0
  const changed = (deps: unknown[], previous?: unknown[]) => !previous || deps.some((value, i) => !Object.is(value, previous[i]))
  const useEffect = (effect: Effect, deps: unknown[]) => {
    const slot = index++
    const before = slots[slot] as { deps: unknown[]; cleanup: ReturnType<Effect> } | undefined
    if (changed(deps, before?.deps)) pending.push(() => {
      before?.cleanup?.()
      slots[slot] = { deps, cleanup: effect() }
    })
  }
  const hooks = {
    useRef<T>(current: T) { return slots[index++] ??= { current } },
    useState<T>(initial?: T) {
      const slot = index++
      return [slots[slot] ?? initial, (next: T) => { slots[slot] = next }]
    },
    useEffect,
    useLayoutEffect: useEffect,
    useMemo<T>(compute: () => T, deps: unknown[]) {
      const slot = index++
      const before = slots[slot] as { deps: unknown[]; value: T } | undefined
      if (before && !changed(deps, before.deps)) return before.value
      const value = compute()
      slots[slot] = { deps, value }
      return value
    }
  }
  return {
    hooks,
    render<T>(render: () => T) {
      index = 0
      const value = render()
      pending.splice(0).forEach(run => run())
      return value
    }
  }
}

test('the lead dock makes zero plugins.render requests on a tab round trip at the same size', () => {
  const mods = component('ClaudeMods')
  const start = mods.indexOf('function Drawing(')
  const end = mods.indexOf('  useEffect(() => {\n    if (state.focus?', start)
  const drawing = stripTypeScriptTypes(`${mods.slice(start, end)}\n}`)
  const { hooks, render } = mockHooks()
  const element = { clientWidth: 320, clientHeight: 200 }
  let measure: () => void
  class MockResizeObserver {
    constructor(callback: () => void) { measure = callback }
    observe() {}
  }
  const viewports: unknown[] = []
  const draw = new Function('useRef', 'useState', 'useEffect', 'ResizeObserver', 'getComputedStyle', 'api', `${drawing}\nreturn Drawing`)(
    (value: unknown) => hooks.useRef(value ?? element), hooks.useState, hooks.useEffect, MockResizeObserver,
    () => ({ lineHeight: '20px' }), { invoke: (name: string, _id: string, request: { viewport: unknown }) => {
      assert.equal(name, 'plugins.render')
      viewports.push(request.viewport)
      return Promise.resolve(null)
    } }
  )
  const update = () => render(() => draw({ sessionId: 'lead', component: 'Pane', instanceId: 'mod', revision: 1, state: {}, docked: true }))
  update()
  update()
  assert.deepEqual(viewports.splice(0), [{ columns: 40, rows: 10, isFullscreen: true }])

  for (const width of [0, 8, 320]) {
    element.clientWidth = width
    element.clientHeight = width === 320 ? 200 : 0
    measure!()
    update()
  }
  assert.equal(viewports.length, 0)

  element.clientWidth = 400
  measure!()
  update()
  assert.deepEqual(viewports, [{ columns: 50, rows: 10, isFullscreen: true }])
})

test('the lead transcript calculates its list zero times when tab selection returns equivalent tasks', () => {
  const panel = component('ChatPanel')
  const stableTasks = panel.slice(panel.indexOf('function useStableWorkerTasks('), panel.indexOf('function sameTranscriptMessages('))
  // 목록은 timeline 메모가 안정된 workerTasks를 받아 만든다
  const timeline = panel.match(/const timeline = useMemo\(\(\) => transcriptTimeline\(messages, workerTasks\), (\[messages, workerTasks\])\)/)?.[1]
  assert.ok(timeline)
  const binding = panel.match(/const workerTasks = (useStableWorkerTasks\(workerTabs\?\.tasks\))/)?.[1]
  assert.ok(binding)
  const { hooks, render } = mockHooks()
  let listRuns = 0
  const useListMemo = (compute: () => unknown, deps: unknown[]) => hooks.useMemo(() => {
    listRuns++
    return compute()
  }, deps)
  const source = stripTypeScriptTypes(stableTasks)
  const leadList = new Function('useMemo', 'useRef', 'useLayoutEffect', 'useListMemo', `${source}\nreturn (workerTabs, messages) => { const workerTasks = ${binding}; return useListMemo(() => new Map(workerTasks?.map(task => [task.id, task])), ${timeline}) }`)
    (hooks.useMemo, hooks.useRef, hooks.useLayoutEffect, useListMemo)
  const task: WorkerViewTask = { id: 'worker', title: 'Work', status: 'running', startedAt: 1, waitingPermission: false }
  const messages: unknown[] = []
  const update = (selected: string | null, worker = task) => render(() => leadList({ tabs: { selected }, tasks: [{ ...worker }] }, messages))
  const initial = update(null)
  assert.equal(listRuns, 1)
  assert.equal(update(task.id), initial)
  assert.equal(update(null), initial)
  assert.equal(listRuns - 1, 0)

  const finished = { ...task, status: 'done' as const, endedAt: 2 }
  assert.deepEqual(update(null, finished), new Map([[task.id, finished]]))
  assert.equal(listRuns, 2)
})

test('the chat keeps the same view on a conversation switch yet compares update numbers only within the selected conversation', async () => {
  const panel = component('ChatPanel')
  const start = panel.indexOf('  useEffect(() => {\n    let alive = true')
  const end = panel.indexOf('  }, [conversationId])', start)
  const body = stripTypeScriptTypes(panel.slice(start + '  useEffect('.length, end + '  }'.length))
  type Snap = { version: number; messages: string[]; account: { id: string; provider: string }; model?: string; effort?: string }
  const view = { snapshot: null as Snap | null, effort: 'default' }
  const histories: Record<string, Snap> = {}
  let resolveFirstSnapshot!: (snapshot: Snap) => void
  const firstSnapshot = new Promise<Snap>(resolve => { resolveFirstSnapshot = resolve })
  let listener: (message: unknown) => void = () => undefined
  const values: Record<string, unknown> = {
    conversationViewKey: 'lead', awaitingDraftSnapshot: false, previousView: { current: null }, mounted: { current: false },
    refreshRef: { current: null }, appliedPrefill: { current: null }, recalledPrompt: { current: null }, switchingSend: { current: false }, externalSend: { current: null }, takePrefill: () => '', sendInFlight: { current: false }, console: { info() {}, warn() {} }, window: { addEventListener() {}, removeEventListener() {} },
    Promise, Math, JSON, t,
    setSnapshot: (next: Snap | null | ((s: Snap | null) => Snap | null)) => { view.snapshot = typeof next === 'function' ? next(view.snapshot) : next },
    setEffort: (effort: string) => { view.effort = effort },
    sameTranscriptMessages: (a: string[], b: string[]) => a.join() === b.join(),
    consumeWorkerEvent: () => false, errText: String, setError: (e: unknown) => { if (e) throw new Error(String(e)) },
    applyTranscriptEvent: (messages: string[], event: { text: string }) => [...messages, event.text],
    api: {
      invoke: async (channel: string, id: string) => {
        if (channel === 'chat.refreshSettings') return { model: 'old-model', effort: 'low' }
        return id === 'D' ? firstSnapshot : histories[id]
      },
      onChatEvent: (callback: (message: unknown) => void) => { listener = callback; return () => undefined }
    }
  }
  const scope = new Proxy(values, { has: () => true, get: (target, key) => typeof key === 'symbol' ? undefined : key in target ? target[key] : () => undefined })
  const open = (conversationId: string, carry: 'draft' | 'switch' | null = null) => (Object.assign(values, { conversationId, awaitingDraftSnapshot: carry === 'draft', switchingSend: { current: carry === 'switch' } }), new Function('scope', `with (scope) { return (${body})() }`)(scope) as () => void)
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))
  const reply = (conversationId: string, version: number, text: string) => listener({ conversationId, version, event: { t: 'text', text } })
  const account = { id: 'a', provider: 'codex' }
  histories.A = { version: 9, messages: ['A'], account, model: 'old-model', effort: 'low' }
  histories.B = { version: 2, messages: ['B'], account }
  let close = open('A'); await settle()
  assert.deepEqual(view.snapshot?.messages, ['A'])
  // 같은 화면에서 더 낮은 번호의 세션 B를 고르면 B 본문과 이후 답변이 보이고, A의 늦은 응답·B 안의 늦은 갱신은 버린다
  close(); close = open('B')
  histories.B = { version: 3, messages: ['B', 'B live'], account }
  reply('B', 3, 'B live')
  assert.deepEqual([view.snapshot?.version, view.snapshot?.messages], [9, ['A']])
  await settle(); await settle()
  assert.deepEqual([view.snapshot?.version, view.snapshot?.messages], [3, ['B', 'B live']])
  reply('A', 10, 'A late'); reply('B', 2, 'B stale')
  reply('B', 4, 'B reply')
  assert.deepEqual([view.snapshot?.version, view.snapshot?.messages], [4, ['B', 'B live', 'B reply']])
  // 다시 높은 번호의 A로 돌아가도 A 본문을 받는다
  close(); close = open('A'); await settle()
  assert.deepEqual(view.snapshot?.messages, ['A'])
  // 초기 초안(이전 화면 키 없음)·일반/원격 번호 변경·리드 바꾸기 전송도 새 번호의 첫 스냅샷 전에는 이전 본문에 섞지 않고, 이후 새 본문·답변을 받는다
  const cases = [['draft', null], ['rekey', 'lead'], ['remote', 'lead'], ['switch', 'lead']] as const
  for (const [carry, key] of cases) {
    histories.C = { version: 12, messages: ['C', 'C live'], account }
    values.previousView = { current: key ? { id: 'A', key } : null }
    close(); close = open('C', carry === 'draft' ? 'draft' : carry === 'switch' ? 'switch' : null)
    listener({ conversationId: 'C', version: 99, event: { t: 'rekeyed', from: 'C', to: 'D' } })
    reply('C', 10, 'C live')
    assert.deepEqual(view.snapshot?.messages, ['A'], carry)
    await settle(); await settle()
    assert.deepEqual([view.snapshot?.version, view.snapshot?.messages], [12, ['C', 'C live']], carry)
    reply('C', 13, 'C reply')
    assert.deepEqual(view.snapshot?.messages, ['C', 'C live', 'C reply'], carry)
    close(); close = open('A'); await settle()
    assert.deepEqual(view.snapshot?.messages, ['A'], carry)
  }
  close(); close = open('D', 'draft')
  await settle() // Earlier settings have returned while the first snapshot is still pending.
  assert.deepEqual([view.snapshot?.model, view.effort], ['old-model', 'low'])
  resolveFirstSnapshot({ version: 1, messages: ['D'], account, model: 'new-model', effort: 'high' })
  await settle()
  assert.deepEqual([view.snapshot?.messages, view.snapshot?.model, view.snapshot?.effort, view.effort], [['D'], 'new-model', 'high', 'high'])
  close()
})

test('opening a window from the header ends on unresponsive and removes the wait listeners', async () => {
  const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const start = main.indexOf('async function openFromHeader(')
  const end = main.indexOf('\n}', start)
  const source = stripTypeScriptTypes(main.slice(start, end + 2))
  const webContents = new EventEmitter()
  const win = Object.assign(new EventEmitter(), { id: 1, isVisible: () => false, webContents })
  const warnings: string[] = []
  const open = new Function('bringWindow', 'exiting', 'log', 't', `${source}\nreturn openFromHeader`)(
    () => win, false, { warn: (_area: string, message: string) => warnings.push(message) }, t
  ) as (role: 'main') => Promise<void>

  const opening = open('main')
  assert.equal(win.emit('unresponsive'), true)
  await assert.rejects(opening, /응답하지 않습니다/)
  assert.match(warnings.join('\n'), /unresponsive/)
  assert.deepEqual(win.eventNames(), [])
  assert.deepEqual(webContents.eventNames(), [])

  const retry = open('main')
  assert.equal(win.emit('show'), true)
  await retry
  assert.deepEqual(win.eventNames(), [])
  assert.deepEqual(webContents.eventNames(), [])
})
