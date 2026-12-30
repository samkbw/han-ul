import './helpers/i18n'
import { t } from '../src/shared/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mock, test } from 'node:test'
import { showAfter } from '../src/renderer/src/delayedKey'
import { closeConversationTab } from '../src/renderer/src/conversationTabClose'
import { answerConfirm, subscribeConfirm, type ConfirmRequest } from '../src/renderer/src/confirm'

const panel = readFileSync(new URL('../src/renderer/src/components/ChatPanel.tsx', import.meta.url), 'utf8')
const picker = readFileSync(new URL('../src/renderer/src/components/SessionPicker.tsx', import.meta.url), 'utf8')

test('loading text appears only when the same conversation waits more than 0.3 s', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const shown: string[] = [] as string[]
    const cancelA = showAfter('A', 300, key => shown.push(key))
    mock.timers.tick(200); cancelA()
    const cancelB = showAfter('B', 300, key => shown.push(key))
    mock.timers.tick(299); assert.equal(shown.length, 0)
    mock.timers.tick(1); assert.deepEqual(shown, ['B']); cancelB()
    showAfter(null, 300, (key: string) => shown.push(key)); mock.timers.tick(1000)
    assert.deepEqual(shown, ['B'])
  } finally { mock.timers.reset() }
  assert.match(panel, /useDelayedKey\(loadingKey, 300\)/)
  assert.match(panel, /showLoading && <div[^>]*>[\s\S]{0,60}\{t\('chat:loadingConversation'\)\}/)
  assert.equal(t('chat:loadingConversation'), '대화를 불러오는 중…')
})

test('chat and tabs share listed titles for the same account and session', () => {
  const tabs = readFileSync(new URL('../src/renderer/src/components/ConversationTabs.tsx', import.meta.url), 'utf8')
  assert.match(panel, /const title = listedTitle \?\? conversation\?\.title/)
  assert.match(panel, /useListedTitle\(conversation\?\.projectId, conversationId, workerView \? conversation\?\.leadAccountId : undefined\)/)
  assert.ok(!/\{conversation\?\.title \?\? t\('ai:chat'\)\}/.test(panel))
  assert.match(tabs, /useListedConversation\(conversation\?\.projectId, conversation\?\.id, conversation\?\.leadAccountId\)/)
  assert.match(picker, /export function useListedTitle[\s\S]*?useListedConversation\(projectId, id, accountId\)\?\.title/)
  assert.match(picker, /export function useListedConversation[\s\S]*?useList\(projectId[\s\S]*?c\.leadAccountId === accountId/)
  assert.match(picker, /export function useConversations[\s\S]*?const items = useList\(projectId\)/)
})

test('the conversation tab row contains tabs and add, with team controls outside the scrolling worker tabs', () => {
  const tabs = readFileSync(new URL('../src/renderer/src/components/ConversationTabs.tsx', import.meta.url), 'utf8')
  const workers = readFileSync(new URL('../src/renderer/src/components/WorkerTabs.tsx', import.meta.url), 'utf8')
  const style = readFileSync(new URL('../src/renderer/src/components/conversationTabs.css', import.meta.url), 'utf8')
  const workerStyle = readFileSync(new URL('../src/renderer/src/components/workerTabs.css', import.meta.url), 'utf8')
  assert.match(tabs, /className="worker-tabs conversation-tabs-strip"[^>]+role="tablist"[\s\S]*?onWheel=[\s\S]*?scrollLeft[\s\S]*?<\/div>\s*<button[^>]+conversation-tab-add[^>]*>\+<\/button>\s*\{menu && menuTab/)
  assert.match(style, /\.conversation-tabs-strip\s*\{[^}]*flex: 0 1 auto;[^}]*min-width: 0;/)
  assert.match(workers, /className="worker-view-bar">\s*\{tabs\}\s*<div className="worker-view-controls">\{children\}/)
  assert.match(workers, /<WorkerViewBar tabs=\{<div className="worker-tabs" role="tablist"[^>]*>[\s\S]*?<\/div>\}>\{children\}<\/WorkerViewBar>/)
  assert.match(workerStyle, /\.worker-tabs\s*\{[^}]*overflow-x: auto;/)
  assert.match(workerStyle, /\.worker-view-controls\s*\{[^}]*margin-inline-start: auto;/)
})

test('chat controls share the worker tab row and CLI controls share the session row', () => {
  const column = readFileSync(new URL('../src/renderer/src/components/ChatColumn.tsx', import.meta.url), 'utf8')
  assert.match(column, /className="conversation-view" hidden=\{!visible\}>\s*\{cli && view === 'cli' && <WorkerViewBar>\s*<span className="chat-title cli-info"[\s\S]*?cli\.mode === 'resume' && <div className="worker-view-team"[^>]*>\s*<TeamStrip combined[\s\S]*?\{visible && menu\}\s*<\/WorkerViewBar>/)
  assert.match(column, /children\(view === 'chat' \? menu : null\)/)
  assert.match(panel, /\(workerView \|\| selectedSubagent\) && <WorkerTabs[\s\S]*?\{workerView && <div className="worker-view-team" hidden=\{!!transition\}>\{leadStrip\}<\/div>\}\s*\{transition && <LeadTransitionLabel transition=\{transition\} \/>\}\s*\{headerActions\}\s*<\/WorkerTabs>/)
  assert.doesNotMatch(panel, /headerModelName|chat-head-model|\{workerView && chatHeader\}/)
  assert.match(panel, /<MessengerRoomHead[^>]*lead=\{leadStrip\}/)
  assert.match(panel, /<MessengerRoomHead title=\{mini\.room\.title \?\? title \?\? /, 'a task room keeps the task as its title when reopened')
})

test('tab close controls share the existing close action and the active conversation menu closes the selected tab', () => {
  const tabs = readFileSync(new URL('../src/renderer/src/components/ConversationTabs.tsx', import.meta.url), 'utf8')
  const column = readFileSync(new URL('../src/renderer/src/components/ChatColumn.tsx', import.meta.url), 'utf8')
  assert.match(tabs, /onClose=\{\(\) => onCloseTab\(tab\.id\)\}/)
  assert.match(tabs, /onAuxClick=\{event => \{ if \(event\.button === 1\) \{ event\.preventDefault\(\); onClose\(\)/)
  assert.match(tabs, /className="workspace-tab-close"[^>]+onClick=\{onClose\}><span className="close-mark">×/)
  assert.match(tabs, /onContextMenu=\{onMenu\}[\s\S]*?role="tab"/)
  assert.match(tabs, /onClose=\{\(\) => onCloseTab\(menuTab\.id\)\} closeMenu=\{close\} context/)
  assert.match(column, /<ConversationTabActions conversation=\{listed \?\? conversation\}[\s\S]*?onClose=\{onCloseTab\}/)
  assert.match(column, /onCloseTab=\{\(\) => void requestCloseTab\(selectedTabId\)\}/)
})

test('closing a tab prompts for lead or CLI work and closes only the requested tab after confirmation', async () => {
  const closed: string[] = []
  const cliReads: string[] = []
  let request: ConfirmRequest | null = null
  const unsubscribe = subscribeConfirm(next => { request = next })
  const close = async (id: string) => { closed.push(id); return true }
  const cliState = async (id: string) => {
    cliReads.push(id)
    return id === 'busy-terminal' ? 'busy' as const : 'idle' as const
  }
  const confirm = (accepted: boolean) => {
    assert.ok(request)
    assert.equal(request.title, '실행 중입니다. 닫을까요?')
    answerConfirm(request.id, accepted)
  }
  try {
    await closeConversationTab('idle-tab', false, ['idle-terminal'], cliState, close)
    assert.equal(request, null)
    const lead = closeConversationTab('lead-tab', true, [], cliState, close)
    confirm(false)
    await lead
    const cli = closeConversationTab('cli-tab', false, ['busy-terminal'], cliState, close)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(closed, ['idle-tab'])
    confirm(true)
    await cli
    const unknown = closeConversationTab('unknown-cli-tab', false, ['starting-terminal'], async () => 'unknown', close)
    await new Promise(resolve => setImmediate(resolve))
    confirm(false)
    await unknown
    assert.deepEqual(cliReads, ['idle-terminal', 'busy-terminal'])
    assert.deepEqual(closed, ['idle-tab', 'cli-tab'])
  } finally {
    if (request) answerConfirm((request as ConfirmRequest).id, false)
    unsubscribe()
  }
})
