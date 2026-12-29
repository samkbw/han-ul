import './helpers/i18n'
import { t } from '../src/shared/i18n'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { applyEchoMessages, applyTranscriptEvent, CHAT_EVENT, restoreInputAttachments, restoreInputText, type Api, type Attachment, type ChatEvent, type Message } from '../src/shared/ipc-types'
import type { ComposerSendResult, LeadUsageChoice, LeadUsageNotice } from '../src/shared/leadUsage'
import { splitScheduleReply } from '../src/shared/messenger'
import { composeAddon, splitAddon } from '../src/shared/addonMessage'

const component = (name: string) => readFileSync(new URL(`../src/renderer/src/components/${name}.tsx`, import.meta.url), 'utf8')

test('chat subscribers share one IPC listener and release it on the last cleanup', async t => {
  const ipc = new EventEmitter()
  const preload: Pick<Api, 'onChatEvent'> = {
    onChatEvent(callback) {
      ipc.on(CHAT_EVENT, callback)
      return () => { ipc.off(CHAT_EVENT, callback) }
    }
  }
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: preload } })
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  // Execute the renderer module with the fake preload without pulling browser globals into tsc.node.
  const source = readFileSync(new URL('../src/renderer/src/api.ts', import.meta.url), 'utf8')
  const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64')
  const { api }: { api: Api } = await import(moduleUrl)
  const received: ChatEvent[][] = Array.from({ length: 12 }, () => [])
  const cleanup = received.map(messages => api.onChatEvent(event => messages.push(event)))
  const first: ChatEvent = { conversationId: 'lead', version: 1, event: { t: 'idle' } }
  const second: ChatEvent = { conversationId: 'worker', taskId: 'task', version: 2, event: { t: 'idle' } }
  assert.equal(ipc.listenerCount(CHAT_EVENT), 1)
  ipc.emit(CHAT_EVENT, first)
  assert.deepEqual(received, cleanup.map(() => [first]))

  cleanup[0]()
  cleanup[0]()
  assert.equal(ipc.listenerCount(CHAT_EVENT), 1)
  ipc.emit(CHAT_EVENT, second)
  assert.deepEqual(received, cleanup.map((_, index) => index === 0 ? [first] : [first, second]))

  cleanup.slice(1).forEach(off => off())
  assert.equal(ipc.listenerCount(CHAT_EVENT), 0)
  const remount = api.onChatEvent(event => received[0].push(event))
  cleanup[0]()
  assert.equal(ipc.listenerCount(CHAT_EVENT), 1)
  ipc.emit(CHAT_EVENT, second)
  assert.deepEqual(received[0], [first, second])
  remount()
  assert.equal(ipc.listenerCount(CHAT_EVENT), 0)
})

test('streaming updates preserve previous replies and tool objects', () => {
  const message = (id: string, role: Message['role'], text: string): Message =>
    ({ id, role, text, provider: 'claude', accountId: 'account', createdAt: 1, kind: null })
  const previousReply = message('previous', 'lead', 'A **completed** reply')
  const history = applyTranscriptEvent([previousReply], {
    t: 'activity', id: 'tool', activity: { type: 'commandExecution', name: 'Bash', status: 'completed' }
  }, 'account', 'claude')
  const prompt = message('prompt', 'user', 'Continue')
  const started = applyEchoMessages(history, [prompt])
  const first = applyTranscriptEvent(started, { t: 'text', id: 'live', delta: 'first' }, 'account', 'claude')
  const next = applyTranscriptEvent(first, { t: 'text', id: 'live', delta: ' second' }, 'account', 'claude')
  assert.equal(next[0], previousReply)
  assert.equal(next[1], history[1])
  assert.equal(next[1].activity, history[1].activity)
  assert.equal(next[2], prompt)
  assert.notEqual(next[3], first[3])
  assert.equal(first[3].text, 'first')
  assert.equal(next[3].text, 'first second')
})

test('transcript memo and stable props isolate completed Markdown and Claude tools', () => {
  const panel = component('ChatPanel')
  const transcript = panel.slice(panel.indexOf('const transcript = useMemo('), panel.indexOf('}, [timeline, historyStart, requestId', panel.indexOf('const transcript = useMemo(')))
  assert.doesNotMatch(transcript, /\bsnapshot\b/)
  assert.match(transcript, /const visible = timeline\.slice\(historyStart\)[\s\S]*groupClaudeActivities\(visible/)
  assert.match(panel, /const onReplyError = useCallback\(.*\[\]\)/)
  assert.match(panel, /<MarkdownReply [^>]*onError=\{onReplyError\}/)
  assert.match(component('MarkdownReply'), /export const MarkdownReply = memo\(/)
  assert.match(component('ClaudeActivity'), /export const ClaudeActivity = memo\(/)
})

test('snapshot equality detects same-length edits to earlier messages and nested tool inputs', () => {
  const panel = component('ChatPanel')
  const comparison = panel.slice(panel.indexOf('function sameTranscriptMessages('), panel.indexOf('const TRANSCRIPT_PAGE_SIZE'))
  assert.doesNotMatch(comparison, /JSON\.stringify/)
  const sameMessages = new Function(stripTypeScriptTypes(comparison) + '\nreturn sameTranscriptMessages')
    () as (a: Message[], b: Message[]) => boolean
  const original: Message[] = [
    { id: 'tool', role: 'activity', text: '', provider: 'codex', accountId: null, createdAt: 1, kind: null,
      activity: { name: 'Bash', status: 'completed', input: { command: 'git diff', args: ['--stat'] } } },
    { id: 'answer', role: 'lead', text: 'done', provider: 'codex', accountId: null, createdAt: 2, kind: null }
  ]
  const clone = structuredClone(original)
  assert.equal(sameMessages(original, clone), true)
  clone[0].activity!.input = { command: 'git diff', args: ['--name'] }
  assert.equal(sameMessages(original, clone), false)
  assert.equal(sameMessages(original, [{ ...original[0], elapsedMs: 1000 }, original[1]]), false)
  assert.equal(sameMessages(original, [original[0], { ...original[1], text: 'next' }]), false)
  assert.equal(sameMessages(original, [original[1]]), false)
})

test('content changes follow the bottom once and leave an active send glide alone', () => {
  const panel = component('ChatPanel')
  assert.equal([...panel.matchAll(/previousContent\.current =/g)].length, 1)
  assert.match(panel, /const glide = claudeGlide\.current\s*if \(glide\) \{[\s\S]*?\n {8}return\s*\}\s*if \(Date\.now\(\) - claudeSentAt\.current < CLAUDE_GLIDE_MS\)/)
  assert.match(panel, /claudeSentAt\.current = Date\.now\(\)\s*claudeGlide\.current \?\?= claudeScrollToBottom\(body, true\)/)
})

test('MOD state is pulled only on change notices and unchanged snapshots skip state updates', () => {
  const mods = component('ClaudeMods')
  assert.match(mods, /JSON\.stringify\(next\)\s*if \(snapshotKey\.current === key\) return\s*snapshotKey\.current = key\s*setState\(next\)/)
  assert.match(mods, /if \(alive\) updateState\(s\)/)
  assert.match(mods, /api\.onClaudeModsChanged\(id => \{ if \(id === sessionId\) void pull\(\) \}\)/)
  assert.doesNotMatch(mods, /setInterval\(/)
  assert.match(mods, /export const ClaudeMods = memo\(ClaudeModsView\)/)
})

function mockComposerSend(provider: 'claude' | 'codex' = 'claude') {
  const panel = component('ChatPanel')
  const sendSource = panel.slice(panel.indexOf('  const draftInput = input'), panel.indexOf('  const canType ='))
  const idleSource = panel.slice(panel.indexOf("      if ((event.t === 'user' && event.acknowledged)"), panel.indexOf('      // 사용자 되돌림'))
  const makeHandlers = new Function('context', `with (context) {
    ${stripTypeScriptTypes(sendSource)}
    return { send, idle: () => { ${idleSource} } }
  }`)
  const calls: { text: string; attachments: Attachment[]; resolve: (result: ComposerSendResult) => void; reject: (error: Error) => void }[] = []
  type UsagePrompt = { notice: LeadUsageNotice; submitted?: { text: string; attachments: Attachment[] } }
  const noop = () => {}
  const context = {
    t, restoreInputText, restoreInputAttachments, splitScheduleReply, composeAddon,
    making: null as string | null, setMaking: (making: string | null) => { context.making = making },
    prompt: 'lead',
    leadUsageBanner: null,
    useLayoutEffect: (effect: () => void) => effect(),
    useState: <T,>(value?: T) => [value, noop],
    useRef: <T,>(value: T) => ({ current: value }),
    input: '추가 질문', attachments: [] as Attachment[], sending: false,
    pending: null as string | null, error: '',
    leadUsagePrompt: null as UsagePrompt | null,
    sendInFlight: { current: false }, switchingSend: { current: false }, externalSend: { current: null },
    mounted: { current: true }, appliedPrefill: { current: {} },
    conversationId: 'conversation', sessionId: 'session', leadProvider: provider, commandProvider: provider, provider,
    snapshot: { switching: false }, draft: null, mini: undefined, commands: [],
    workerView: false, conversation: null, composerBuffer: undefined as object | undefined,
    transitionLocked: false, attaching: false, changingPermission: false, rcCommands: [], ideContextAvailable: false,
    refocusInput: false, carriedPending: null, followsLatest: { current: false },
    chatBody: { current: null }, inputRef: { current: null },
    opensPluginsSettings: () => false, opensMcpSettings: () => false, hanulAction: () => null,
    setLeadUsageBanner: noop, setSnapshot: noop, setHasNewContent: noop, setCommands: noop,
    refreshRef: { current: async () => {} }, refresh: async () => {},
    event: { t: 'idle' }, alive: true, adopted: true,
    errText: (error: Error) => error.message,
    setError: (error: string) => { context.error = error },
    setInput: (update: (current: string) => string) => { context.input = update(context.input) },
    setAttachments: (update: (current: Attachment[]) => Attachment[]) => { context.attachments = update(context.attachments) },
    setSending: (sending: boolean) => { context.sending = sending },
    setPendingSend: (pending: string | null) => { context.pending = pending },
    setLeadUsagePrompt: (prompt: UsagePrompt | null) => { context.leadUsagePrompt = prompt },
    api: { invoke: (method: string, id: string, text: string, attachments: Attachment[]) => {
      assert.equal(method, 'chat.send')
      assert.equal(id, 'conversation')
      return new Promise<ComposerSendResult>((resolve, reject) => calls.push({ text, attachments, resolve, reject }))
    } }
  }
  const render = () => makeHandlers(context) as { send: (invert?: boolean, choice?: LeadUsageChoice, text?: string) => Promise<void>; idle: () => void }
  return { context, calls, render }
}

test('an advanced tab keeps the pending send choice when the chat panel is detached', async () => {
  const { context, calls, render } = mockComposerSend()
  context.composerBuffer = {}
  const sending = render().send()
  context.mounted.current = false
  const notice = { accountId: 'lead' } as LeadUsageNotice
  calls[0].resolve({ id: 'conversation', sent: false, notice })
  await sending
  assert.deepEqual(context.leadUsagePrompt, { notice, submitted: { text: '추가 질문', attachments: [] } })
})

test('a Claude send leaves the composer before IPC settles and stays locked across the previous turn ending', async () => {
  const { context, calls, render } = mockComposerSend()
  const { send, idle } = render()
  const sending = send()
  assert.equal(context.input, '')
  assert.equal(context.pending, '추가 질문')
  assert.equal(calls[0].text, '추가 질문')
  idle()
  assert.equal(context.sending, true)
  assert.equal(context.pending, '추가 질문')
  await send()
  assert.equal(calls.length, 1)

  context.input = '추가 질문'
  calls[0].resolve({ id: 'conversation', sent: true })
  await sending
  assert.equal(context.input, '추가 질문')
  assert.equal(context.sending, false)
})

test('an add-on request carries its mark to the AI and keeps it until the message is accepted', async () => {
  const { context, calls, render } = mockComposerSend()
  context.making = 'answer-1'
  const rejected = render().send()
  assert.match(calls[0].text, /answerId=answer-1\]$/)
  assert.equal(splitAddon(calls[0].text).text, '추가 질문')
  calls[0].reject(new Error('전송 실패'))
  await rejected
  assert.equal(context.making, 'answer-1')
  assert.equal(context.input, '추가 질문')
  const accepted = render().send()
  calls[1].resolve({ id: 'conversation', sent: true })
  await accepted
  assert.equal(context.making, null)
})

test('a rejected send restores the submitted text and preserves the next draft', async () => {
  const { context, calls, render } = mockComposerSend()
  const sending = render().send()
  context.input = '새로 작성한 글'
  calls[0].reject(new Error('전송 실패'))
  await sending
  assert.equal(context.input, '추가 질문\n새로 작성한 글')
  assert.equal(context.pending, null)
  assert.equal(context.sending, false)
  assert.equal(context.error, '전송 실패')
})

test('a lead usage retry sends the submitted draft and a refresh error cannot restore an accepted message', async () => {
  const { context, calls, render } = mockComposerSend()
  const file: Attachment = { path: 'a.txt', name: 'a.txt', kind: 'file', size: 1 }
  context.attachments = [file]
  const sending = render().send()
  const notice: LeadUsageNotice = { accountId: 'lead', windows: [], muteUntil: 0, busy: false }
  calls[0].resolve({ id: 'conversation', sent: false, notice })
  await sending
  const prompt = context.leadUsagePrompt
  assert.ok(prompt?.submitted)
  context.input = '다음 초안'
  const nextFile: Attachment = { ...file, path: 'b.txt', name: 'b.txt' }
  context.attachments = [file, nextFile]
  context.refreshRef.current = async () => { throw new Error('새로고침 실패') }
  const retry = render().send(false, { action: 'keep', notice: prompt.notice }, prompt.submitted.text)
  assert.equal(calls[1].text, '추가 질문')
  assert.deepEqual(calls[1].attachments, [file])
  calls[1].resolve({ id: 'conversation', sent: true })
  await retry
  assert.equal(context.input, '다음 초안')
  assert.deepEqual(context.attachments, [nextFile])
  assert.equal(context.error, '새로고침 실패')
})

test('Codex keeps the draft until the existing follow-up succeeds', async () => {
  const { context, calls, render } = mockComposerSend('codex')
  const sending = render().send(true)
  assert.equal(context.input, '추가 질문')
  assert.equal(context.pending, null)
  calls[0].resolve({ id: 'conversation', sent: true })
  await sending
  assert.equal(context.input, '')
})
