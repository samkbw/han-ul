import './helpers/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SparePool, WindowAssignments, profileOf } from '../src/main/windows/prewarm'
import { WindowRegistry } from '../src/main/windowRegistry'
import { ChatTabs } from '../src/main/chatTabs'
import { PermissionQueue } from '../src/main/permission'
import { TabPermissionRouting } from '../src/main/permission/tabRouting'

class FakeWin {
  static next = 1
  readonly id = FakeWin.next++
  destroyed = false
  private handlers = new Map<string, (() => void)[]>()
  isDestroyed() { return this.destroyed }
  once(event: string, cb: () => void) { this.handlers.set(event, [...(this.handlers.get(event) ?? []), cb]) }
  emit(event: string) { const list = this.handlers.get(event) ?? []; this.handlers.delete(event); for (const cb of list) cb() }
}

test('profile: only main windows share the webview spare', () => {
  assert.equal(profileOf('main'), 'main')
  assert.equal(profileOf('room'), 'basic')
  assert.equal(profileOf('mini'), 'basic')
})

test('spare pool keeps one window per profile, take empties it, fill makes the next', () => {
  const made: string[] = [], wins: FakeWin[] = []
  const pool = new SparePool(p => { made.push(p); const w = new FakeWin(); wins.push(w); return w })
  pool.fill('main'); pool.fill('main'); pool.fill('basic')
  assert.deepEqual(made, ['main', 'basic'])
  const spare = wins[0]
  assert.equal(pool.has(spare), true)
  const taken = pool.take('main')!
  assert.equal(taken.win, spare)
  assert.equal(taken.ready, false)
  assert.equal(pool.has(spare), false)
  assert.equal(pool.take('main'), undefined)
  pool.fill('main')
  wins[2].emit('ready-to-show')
  assert.equal(pool.take('main')!.ready, true)
})

test('closed or destroyed spare is not handed out', () => {
  const pool = new SparePool(() => new FakeWin())
  pool.fill('basic')
  const win = pool.all()[0]
  win.destroyed = true
  assert.equal(pool.take('basic'), undefined)
  pool.fill('basic')
  const second = pool.all()[0]
  second.emit('closed')
  assert.deepEqual(pool.all(), [])
})

test('assignment waits until assigned, then answers at once (reload too)', async () => {
  const a = new WindowAssignments()
  let got: unknown
  const waiting = a.wait(7).then(v => { got = v })
  await Promise.resolve()
  assert.equal(got, undefined)
  a.assign(7, { kind: 'room', room: 'r1' })
  await waiting
  assert.deepEqual(got, { kind: 'room', room: 'r1' })
  assert.deepEqual(await a.wait(7), { kind: 'room', room: 'r1' })
  a.forget(7)
  let late = false
  void a.wait(7).then(() => { late = true })
  await Promise.resolve()
  assert.equal(late, false)
})

test('first show waits for the assigned renderer, and duplicate or forgotten signals do nothing', async () => {
  const a = new WindowAssignments()
  let shown = 0
  a.rendered(7)
  a.assign(7, { kind: 'main' }, () => { shown++ })
  await a.wait(7)
  assert.equal(a.pending(7), true)
  assert.equal(shown, 0)
  a.rendered(7)
  a.rendered(7)
  assert.equal(a.pending(7), false)
  assert.equal(shown, 1)
  a.assign(8, { kind: 'mini' }, () => { shown++ })
  a.forget(8)
  a.rendered(8)
  assert.equal(shown, 1)
})

test('prewarmed hidden window is not put in the recent focus order or selected for permission', () => {
  const fake = (id: number, visible = true) => ({ id, visible, isVisible() { return this.visible }, isDestroyed: () => false, isFocused: () => false, isMinimized: () => false, restore() {}, show() {}, focus() {}, webContents: { id, send() {} } })
  const registry = new WindowRegistry<ReturnType<typeof fake>>()
  const main = fake(1), mini = fake(2, false)
  registry.add(main)
  registry.add(mini, false, false, false)
  assert.deepEqual(registry.recent().map(w => w.id), [1])
  assert.equal(registry.focusedOrLast()?.id, 1)
  registry.setProject(mini, 'mini-project', false)
  assert.equal(registry.targetFor('mini-project'), main)
  registry.remove(main)
  assert.equal(registry.focusedOrLast(), undefined)
  assert.equal(registry.targetFor('mini-project'), undefined)
  mini.visible = true
  registry.markFocused(mini)
  assert.equal(registry.targetFor('mini-project'), mini)
  mini.visible = false
  assert.equal(registry.focusedOrLast(), undefined)
  assert.equal(registry.targetFor('mini-project'), undefined)
})

test('permissions for a hidden mini viewing a conversation use the conversation target', () => {
  const mini = { id: 1, visible: true, isVisible() { return this.visible }, isDestroyed: () => false,
    isFocused: () => false, isMinimized: () => false, restore() {}, show() {}, focus() {}, flashFrame() {}, webContents: { id: 1, send() {} } }
  const registry = new WindowRegistry<typeof mini>()
  registry.add(mini)
  const tabs = new ChatTabs(registry, { read: () => undefined, write() {}, find: async () => null, last: async () => null }, () => {})
  const routing = new TabPermissionRouting(registry, tabs, new PermissionQueue(() => {}), () => false, () => undefined)
  routing.setViewing(mini, 'chat')
  assert.equal(routing.target('chat'), mini.id)
  mini.visible = false
  assert.equal(routing.target('chat'), 'chat')
  mini.visible = true
  assert.equal(routing.target('chat'), mini.id)
})

test('windows get kind and room by IPC, not URL query', () => {
  const index = readFileSync('src/main/index.ts', 'utf8')
  const main = readFileSync('src/renderer/src/main.tsx', 'utf8')
  assert.doesNotMatch(index, /\{ room: roomId \}/)
  assert.doesNotMatch(main, /get\('room'\)/)
  assert.match(main, /windowAssignment\(\)/)
  assert.match(index, /webviewTag: profile === 'main'/)
  assert.match(index, /!spares\.has\(w\)/)
})
