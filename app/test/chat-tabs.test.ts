import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { events } from '../src/main/events'
import { Notifier } from '../src/main/notify/notifier'
import { ChatTabs, type SavedChatTabs } from '../src/main/chatTabs'
import { WindowRegistry, type RoutedWindow } from '../src/main/windowRegistry'
import { PermissionQueue } from '../src/main/permission'
import { TabPermissionRouting } from '../src/main/permission/tabRouting'
import { CHAT_TABS_EVENT, sessionKey, type ChatTabsState } from '../src/shared/chatTabs'
import { TAB_PERMISSION_EVENT, type Conversation, type TabPermissionState } from '../src/shared/ipc-types'

class Window implements RoutedWindow {
  focused = false
  focusCalls = 0
  flashes: boolean[] = []
  changed?: ChatTabsState
  permissions?: TabPermissionState
  readonly webContents: RoutedWindow['webContents']
  constructor(readonly id: number) {
    this.webContents = { id, send: (channel, payload) => {
      if (channel === TAB_PERMISSION_EVENT) this.permissions = payload as TabPermissionState
      else {
        assert.equal(channel, CHAT_TABS_EVENT)
        this.changed = payload as ChatTabsState
      }
    } }
  }
  isDestroyed() { return false }
  isMinimized() { return false }
  isFocused() { return this.focused }
  isVisible() { return true }
  flashFrame(value: boolean) { this.flashes.push(value) }
  restore() {}
  show() {}
  focus() { this.focused = true; this.focusCalls++ }
}

const conversation = (id: string, leadAccountId = 'first', projectId = 'project'): Conversation => ({
  id, leadAccountId, projectId, title: id, provider: 'claude', leadModel: 'default', createdAt: 1, updatedAt: 1
})

function fixture() {
  const registry = new WindowRegistry<Window>()
  const first = new Window(1), second = new Window(2)
  registry.add(first); registry.add(second)
  registry.setProject(first, 'project', true); registry.setProject(second, 'project', false)
  const stored = new Map<string, SavedChatTabs>()
  const official = new Map<string, Conversation>()
  const create = () => new ChatTabs(registry, {
    read: project => stored.get(project),
    write: (project, state) => { stored.set(project, state) },
    find: async (project, session) => official.get(sessionKey(session))?.projectId === project ? official.get(sessionKey(session))! : null,
    last: async () => null
  }, (win, value) => win.flashes.push(value))
  const tabs = create()
  return { first, second, official, create, tabs }
}

test('opening and replacing tabs selects an existing session in either window and allows distinct sessions', async () => {
  const { tabs, first, second } = fixture()
  const a = conversation('thread'), b = conversation('other'), separate = conversation('third', 'second')
  await tabs.restore(first, 'project', true, false)
  await tabs.restore(second, 'project', false, false)
  const open = tabs.change(first, 'project', { type: 'open', conversation: a })!
  const firstTabId = open.selectedTabId
  assert.equal(open.tabs.length, 1)
  tabs.change(first, 'project', { type: 'open', conversation: b, newTab: true })
  const duplicate = tabs.change(first, 'project', { type: 'open', conversation: a, newTab: true })!
  assert.equal(duplicate.selectedTabId, firstTabId)
  assert.equal(duplicate.tabs.length, 2)
  const remote = tabs.change(second, 'project', { type: 'open', conversation: b })!
  assert.equal(remote.tabs[0].conversation, null)
  assert.equal(first.focused, true)
  assert.deepEqual(tabs.selected(first), b)
  const separateTab = tabs.change(second, 'project', { type: 'open', conversation: separate })!
  assert.deepEqual(separateTab.tabs[0].conversation, separate)
})

test('a background request to attach a sent draft updates only its original tab', async () => {
  const { tabs, first } = fixture()
  const initial = (await tabs.restore(first, 'project', true, false))!
  const other = tabs.change(first, 'project', { type: 'open', conversation: null, newTab: true })!
  const origin = { tabId: initial.selectedTabId, conversationId: null }
  tabs.change(first, 'project', { type: 'open', conversation: conversation('created'), origin })
  assert.equal(first.changed?.selectedTabId, other.selectedTabId)
  assert.equal(first.changed?.tabs[0].conversation?.id, 'created')
  tabs.change(first, 'project', { type: 'close', tabId: initial.selectedTabId })
  tabs.change(first, 'project', { type: 'open', conversation: conversation('late'), origin })
  assert.equal(first.changed?.tabs.length, 1)
  assert.equal(first.changed?.tabs[0].conversation, null)
  const only = tabs.change(first, 'project', { type: 'close', tabId: other.selectedTabId })!
  assert.equal(only.tabs.length, 1)
  assert.equal(only.tabs[0].conversation, null)
  assert.notEqual(only.selectedTabId, other.selectedTabId)
})

test('background updates leave selection alone, and rekey preserves the tab and running jobs', async () => {
  const { tabs, first } = fixture()
  await tabs.restore(first, 'project', true, false)
  const active = tabs.change(first, 'project', { type: 'open', conversation: conversation('before') })!
  first.focused = true
  const draft = tabs.change(first, 'project', { type: 'open', conversation: null, newTab: true })!
  tabs.activityChanged('before', 'lead', true)
  tabs.activityChanged('before', 'worker', true)
  tabs.rekey('before', 'after', 'second', 'codex')
  tabs.activityChanged('after', 'worker', false, true)
  assert.equal(first.changed?.selectedTabId, draft.selectedTabId)
  assert.equal(first.changed?.tabs[0].id, active.selectedTabId)
  assert.equal(first.changed?.tabs[0].conversation?.id, 'after')
  assert.equal(first.changed?.tabs[0].active, true)
  assert.equal(first.changed?.tabs[0].unread, 1)
  assert.equal(first.flashes.at(-1), true)
  tabs.activityChanged('after', 'lead', false, true)
  assert.equal(first.changed?.tabs[0].active, false)
  assert.equal(first.changed?.tabs[0].unread, 2)
  assert.equal(tabs.activate(first.changed!.tabs[0].conversation!), true)
  assert.equal(first.changed?.tabs[0].unread, 0)
  assert.equal(first.flashes.at(-1), false)
})

test('only Codex background commands allow a completion notification while the tab remains active', async () => {
  const { tabs, first } = fixture()
  await tabs.restore(first, 'project', true, false)
  tabs.change(first, 'project', { type: 'open', conversation: { ...conversation('codex'), provider: 'codex' } })
  const background = { background: 1, backgroundTexts: ['first'] }
  tabs.activityChanged('codex', 'lead', background)
  assert.equal(tabs.running('codex'), true)
  assert.equal(tabs.runningForNotification('codex'), false)
  tabs.activityChanged('codex', 'lead', { ...background, backgroundTexts: ['second'] })
  assert.deepEqual(first.changed?.tabs[0].workActivity?.backgroundTexts, ['second'])
  tabs.activityChanged('codex', 'lead', { ...background, lead: true })
  assert.equal(tabs.runningForNotification('codex'), true)
  tabs.activityChanged('codex', 'lead', { ...background, subagents: 1 })
  assert.equal(tabs.runningForNotification('codex'), true)
  tabs.activityChanged('codex', 'lead', background)
  tabs.activityChanged('codex', 'worker', { worker: true })
  assert.equal(tabs.runningForNotification('codex'), true)
  tabs.change(first, 'project', { type: 'open', conversation: conversation('claude') })
  tabs.activityChanged('claude', 'lead', background)
  assert.equal(tabs.runningForNotification('claude'), true)
})

test('only the finished Codex lead with background commands alone sends a reply notification', async () => {
  const { tabs, first } = fixture()
  await tabs.restore(first, 'project', true, false)
  const shown: string[] = []
  const callbacks: (() => void)[] = []
  const notifier = new Notifier({
    enabled: () => true, seen: () => false, show: note => { shown.push(note.body); return true },
    activity: () => ({ leads: 0, workers: 1, questions: 0, queued: 0 }),
    tabRunning: id => tabs.runningForNotification(id), conversationTitle: id => id, accountName: () => undefined, leadName: () => undefined, lastAnswer: () => undefined,
    conversationOfSession: () => undefined, open: () => {}, now: () => 100000,
    later: fn => { callbacks.push(fn); return () => {} }
  })
  notifier.start()
  try {
    for (const id of ['codex', 'team', 'claude']) {
      const provider = id === 'claude' ? 'claude' : 'codex'
      tabs.change(first, 'project', { type: 'open', conversation: { ...conversation(id), provider }, newTab: true })
      tabs.activityChanged(id, 'lead', { background: 1, backgroundTexts: ['command'] })
      if (id === 'team') tabs.activityChanged(id, 'worker', { worker: true })
      events.emit('turn.finished', { conversationId: id, status: 'done' })
    }
    for (const callback of callbacks) callback()
    assert.deepEqual(shown, ['codex'])
  } finally { notifier.stop() }
})

test('a running tab publishes new official counts even when its active dot stays on', async () => {
  const { tabs, first } = fixture()
  await tabs.restore(first, 'project', true, false)
  tabs.change(first, 'project', { type: 'open', conversation: conversation('working') })
  tabs.activityChanged('working', 'lead', { lead: true, subagents: 1 })
  assert.deepEqual(first.changed?.tabs[0].workActivity, { lead: true, subagents: 1 })
  tabs.activityChanged('working', 'lead', { subagents: 1 })
  tabs.activityChanged('working', 'worker', { background: 2 })
  assert.deepEqual(first.changed?.tabs[0].workActivity, { subagents: 1, background: 2 })
  assert.equal(first.changed?.tabs[0].active, true)
  tabs.activityChanged('working', 'lead', {})
  tabs.activityChanged('working', 'worker', {})
  assert.equal(first.changed?.tabs[0].active, false)
})

test('restart restores the saved selection and resolves official session metadata for each tab', async () => {
  const { tabs, official, first, create } = fixture()
  await tabs.restore(first, 'project', true, false)
  const saved = conversation('saved')
  tabs.change(first, 'project', { type: 'open', conversation: conversation('missing') })
  tabs.change(first, 'project', { type: 'open', conversation: null, newTab: true })
  const selected = tabs.change(first, 'project', { type: 'open', conversation: saved, newTab: true })!
  official.set(sessionKey(saved), { ...saved, title: 'Official title', archived: true })
  const restored = (await create().restore(first, 'project', true, false))!
  assert.equal(restored.selectedTabId, selected.selectedTabId)
  assert.deepEqual(restored.tabs.map(tab => tab.conversation?.title), [undefined, 'Official title'])
  assert.equal(restored.tabs[1].conversation?.archived, true)
})

test('returning to a project cannot publish a restore that belonged to an earlier visit', async () => {
  const registry = new WindowRegistry<Window>()
  const win = new Window(1)
  registry.add(win)
  registry.setProject(win, 'project', true)
  const visits: Array<(value: Conversation | null) => void> = []
  const tabs = new ChatTabs(registry, {
    read: () => undefined,
    write: () => undefined,
    find: async () => null,
    last: () => new Promise(resolve => visits.push(resolve))
  }, () => undefined)
  const earlier = tabs.restore(win, 'project', true, true)
  tabs.remove(win.id)
  const later = tabs.restore(win, 'project', true, true)
  visits[0](conversation('earlier'))
  visits[1](conversation('later'))
  assert.equal(await earlier, null)
  assert.equal((await later)?.tabs[0].conversation?.id, 'later')
})

test('restoring skips a failed official lookup and uses the remaining tab', async () => {
  const registry = new WindowRegistry<Window>()
  const win = new Window(1)
  registry.add(win)
  registry.setProject(win, 'project', true)
  const reachable = conversation('reachable')
  const tabs = new ChatTabs(registry, {
    read: () => ({ selectedTabId: 'failed-tab', tabs: [
      { id: 'failed-tab', session: conversation('failed') },
      { id: 'remaining-tab', session: reachable }
    ] }),
    write: () => {},
    find: async (_project, session) => {
      if (session.id === 'failed') throw new Error('official account unavailable')
      return reachable
    },
    last: async () => null
  }, () => undefined)
  const restored = await tabs.restore(win, 'project', true, false)
  assert.equal(restored?.selectedTabId, 'remaining-tab')
  assert.deepEqual(restored?.tabs.map(tab => tab.conversation?.id), ['reachable'])
})

test('a remote permission for a conversation viewed in both modes follows its advanced tab', async () => {
  const registry = new WindowRegistry<Window>()
  const main = new Window(1), mini = new Window(2)
  registry.add(main); registry.add(mini)
  registry.setProject(main, 'project', true); registry.setProject(mini, 'project', false)
  main.focused = true
  const tabs = new ChatTabs(registry, { read: () => undefined, write: () => {}, find: async () => null, last: async () => null },
    () => {}, win => routing.send(win))
  const queue = new PermissionQueue(() => {}, (_request, id) => routing.target(id),
    (id, request, attention) => routing.changed(request && attention ? id : undefined))
  const routing = new TabPermissionRouting(registry, tabs, queue, win => win === main, () => 'project')
  routing.setViewing(mini, 'shared')
  assert.equal(routing.target('shared'), mini.id)
  await tabs.restore(main, 'project', true, false)
  const open = tabs.change(main, 'project', { type: 'open', conversation: conversation('shared') })!
  const pending = queue.request({ id: 'remote-worker', sessionId: 'worker', provider: 'claude', accountId: 'lead',
    kind: 'command', tool: 'Bash', detail: 'status', raw: {} }, 'shared')
  try {
    assert.equal(main.permissions?.request?.id, 'remote-worker')
    assert.deepEqual(main.permissions?.waiting, ['shared'])
    assert.equal(queue.current(mini.id), null)
    routing.setViewing(mini, null)
    tabs.change(main, 'project', { type: 'close', tabId: open.selectedTabId })
    assert.equal(routing.target('shared'), 'shared')
    assert.equal(main.permissions?.request, null)
    assert.deepEqual(main.permissions?.waiting, ['shared'])
  } finally {
    queue.denyAll('test complete')
    await pending
  }
})

test('the selected tab alone shows permissions, and closed tabs leave requests in the project list', async () => {
  const registry = new WindowRegistry<Window>()
  const win = new Window(1), mini = new Window(2), other = new Window(3)
  for (const item of [win, mini, other]) registry.add(item)
  registry.setProject(win, 'project', true); registry.setProject(mini, 'project', false); registry.setProject(other, 'other', true)
  win.focused = true
  const tabs = new ChatTabs(registry, { read: () => undefined, write: () => {}, find: async () => null, last: async () => null },
    (owner, value) => routing.flashUnread(owner, value), owner => routing.send(owner))
  const queue = new PermissionQueue(() => assert.fail('A tab request must not go through window routing'), (_request, id) => id,
    (id, request, attention) => routing.changed(request && attention ? id : undefined))
  const routing = new TabPermissionRouting(registry, tabs, queue, item => item !== mini, () => 'project')
  await tabs.restore(win, 'project', true, false)
  const first = tabs.change(win, 'project', { type: 'open', conversation: conversation('first') })!
  const second = tabs.change(win, 'project', { type: 'open', conversation: conversation('second'), newTab: true })!
  const request = (id: string, owner: string, providerSession = owner) => queue.request({
    id, sessionId: providerSession, provider: 'claude', accountId: 'lead', tool: 'Write', kind: 'file', detail: 'new file', raw: {}
  }, owner)
  const visible = request('visible', 'second')
  assert.equal(win.permissions?.request?.id, 'visible')
  assert.equal(routing.seen('second'), true)
  assert.equal(win.flashes.includes(true), false)
  const background = request('worker', 'first', 'worker-session')
  const waitingBehind = request('lead', 'first')
  assert.equal(routing.seen('first'), false)
  assert.equal(win.permissions?.request?.id, 'visible')
  assert.deepEqual(win.permissions?.waiting, ['second', 'first'])
  assert.deepEqual(other.permissions?.waiting, [])
  assert.equal(mini.permissions, undefined)
  assert.equal(win.flashes.at(-1), true)
  assert.equal(win.focusCalls, 0)
  assert.equal(win.changed?.selectedTabId, second.selectedTabId)
  tabs.change(win, 'project', { type: 'close', tabId: first.selectedTabId })
  const withoutTab = request('orphan', 'third')
  assert.equal(win.flashes.at(-1), false)
  assert.deepEqual(win.permissions?.waiting, ['second', 'first', 'third'])
  assert.equal(win.permissions?.request?.id, 'visible')
  tabs.change(win, 'project', { type: 'open', conversation: conversation('first') })
  assert.equal(win.permissions?.request?.id, 'worker')
  queue.answer('lead', 'allow')
  assert.equal(queue.currentConversation('first')?.id, 'worker')
  queue.answer('worker', 'allow')
  assert.equal(await background, 'allow')
  assert.equal(win.permissions?.request?.id, 'lead')
  queue.answer('lead', 'deny')
  assert.equal(await waitingBehind, 'deny')
  assert.deepEqual(win.permissions?.waiting, ['second', 'third'])
  tabs.change(win, 'project', { type: 'open', conversation: conversation('third') })
  assert.equal(win.permissions?.request?.id, 'orphan')
  queue.denyAll('test complete')
  assert.deepEqual(await Promise.all([visible, withoutTab]), ['deny', 'deny'])
  assert.deepEqual(win.permissions?.waiting, [])
})

test('a new chat left for another conversation comes back in the same tab until it becomes a conversation', async () => {
  const { tabs, first, official, create } = fixture()
  const a = conversation('a'), b = conversation('b'), sent = conversation('sent')
  official.set('a', a); official.set('b', b)
  const draft = (await tabs.restore(first, 'project', true, false))!.selectedTabId
  const open = (value: Conversation | null) => tabs.change(first, 'project', { type: 'open', conversation: value })!
  assert.equal(open(null).selectedTabId, draft)
  const left = open(a)
  assert.notEqual(left.selectedTabId, draft)
  assert.equal(left.tabs[0].draftId, draft)
  open(b)
  tabs.remove(first.id)
  const restored = (await create().restore(first, 'project', true, false))!
  assert.equal(restored.tabs[0].draftId, draft)
  await tabs.restore(first, 'project', true, false)
  assert.equal(open(null).selectedTabId, draft)

  const created = tabs.change(first, 'project', { type: 'open', conversation: sent, origin: { tabId: draft, conversationId: null, created: true } })!
  assert.equal(created.selectedTabId, draft)
  assert.equal(created.tabs[0].draftId, undefined)
  const next = open(null).selectedTabId
  assert.notEqual(next, draft)

  open(a)
  const late = tabs.change(first, 'project', { type: 'open', conversation: conversation('late'), origin: { tabId: next, conversationId: null, created: true } })!
  assert.equal(late.tabs[0].conversation?.id, 'a')
  assert.equal(late.tabs[0].draftId, undefined)
})
