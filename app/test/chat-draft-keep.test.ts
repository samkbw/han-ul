import './helpers/i18n'
import { ChatComposerBuffer } from '../src/renderer/src/chatComposerBuffer'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'

const renderer = '../src/renderer/src/'
const app = readFileSync(new URL(renderer + 'App.tsx', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const panel = readFileSync(new URL(renderer + 'components/ChatPanel.tsx', import.meta.url), 'utf8').replaceAll('\r\n', '\n')

for (const advanced of [true, false]) test(`${advanced ? 'main' : 'mini'} keeps the draft panel key only for the created conversation`, async () => {
  const panelKey = app.match(/  const chatPanelKey = .*$/m)![0]
  const onCreatedSource = app.slice(app.indexOf('    onCreated: c => {'), app.indexOf('\n  } : null\n  const basicEmpty'))
  const moveDraft = app.slice(app.indexOf('  const moveDraft ='), app.indexOf('  // startWith로 시작한'))
  let current: { id: string } | undefined
  let nextDraft = 0
  const aliases = new Map([['created', 'provisional']])
  const composerBuffer = new ChatComposerBuffer()
  const composerKey = 'draft'
  const composerBuffers = { current: new Map([[composerKey, composerBuffer]]) }
  const context = {
    composerBuffer, composerKey, composerBuffers, conversationKey: (_: string, id: string) => aliases.get(id) ?? id,
    advanced, draftPanelKey: 'empty-0', draftPanelKeys: { current: new Map<string, string>() },
    selectedChatTab: { id: 'tab-1' },
    changeChatTabs: ({ conversation }: { conversation: { id: string } }) => { current = conversation },
    setDraftLeads: () => undefined, setStartDraft: () => undefined,
    viewKey: (id: string) => aliases.get(id) ?? id,
    setDraftPanelNumber: (update: (number: number) => number) => { nextDraft = update(nextDraft) },
    setConversation: (value: { id: string }) => { current = value },
    setListVersion: () => undefined, draftProject: null, mini: { open: () => undefined },
    pick: (value: { id: string }, beforeShow?: () => void) => Promise.resolve().then(() => {
      beforeShow?.()
      context.setConversation(value)
    })
  }
  const create = new Function('context', `with (context) {
    ${stripTypeScriptTypes(panelKey + '\n' + moveDraft)}
    return { chatPanelKey, ${onCreatedSource} }
  }`)
  const { chatPanelKey, onCreated } = create(context)
  onCreated({ id: 'created' })
  await Promise.resolve()
  assert.equal(current?.id, 'created')
  assert.equal(composerBuffers.current.size, 1)
  assert.equal(composerBuffers.current.get('provisional'), composerBuffer)
  assert.equal(chatPanelKey(current?.id), context.draftPanelKey)
  aliases.set('official', 'provisional')
  assert.equal(chatPanelKey('official'), context.draftPanelKey)
  assert.equal(chatPanelKey('other'), 'other')
  assert.equal(nextDraft, advanced ? 0 : 1)
  const opened = new ChatComposerBuffer(), draft = new ChatComposerBuffer()
  composerBuffers.current.set('opened', opened).set(composerKey, draft)
  onCreated({ id: 'opened' })
  assert.equal(composerBuffers.current.get('opened'), opened)
  assert.equal(composerBuffers.current.get(composerKey), draft)
  assert.equal(chatPanelKey('opened'), 'opened')
  assert.match(app, /key=\{conversation \? chatPanelKey\(conversation.id\) : draftPanelKey\}/)
})

test('the first official snapshot takes over from the draft send indicator', () => {
  assert.match(panel, /if \(!sameConversation && !awaitingDraftSnapshot\) \{[\s\S]*?setSnapshot\(null\)/)
  assert.match(panel, /conversation && !snapshot && !awaitingDraftSnapshot &&/)
  assert.match(panel, /pendingSend \|\| \(awaitingDraftSnapshot \? draftSubmission : null\)/)
  assert.match(panel, /setDraftSubmission\(pendingText\)\s*draft\.onCreated/)
  assert.match(panel, /const result = await api\.invoke\('chat\.snapshot',[\s\S]*?setSnapshot\(current =>[\s\S]*?if \(awaitingDraftSnapshot\) setDraftSubmission\(null\)/)
  assert.match(panel, /if \(event\.t === 'idle'\) \{[\s\S]*?void refresh\(provider !== 'codex'\)/)
})

test('rekey after the first draft snapshot keeps the transcript while reading the official ID', async () => {
  assert.match(app, /conversationViewKey=\{conversation && viewKey\(conversation.id\)\}/)
  const start = panel.indexOf('    let alive = true\n    let latestVersion = 0')
  const setup = panel.slice(start, panel.indexOf('    if (!conversationId) return', start))
  const refresh = panel.slice(panel.indexOf('    let requested = 0'), panel.indexOf('    refreshRef.current = refresh'))
  const requests: { id: string; resolve: (snapshot: unknown) => void }[] = []
  const first = { version: 1, messages: [{ id: 'official-item', text: 'live text' }] }
  const context = {
    composerBuffer: undefined,
    snapshot: null as typeof first | null,
    draftSubmission: 'first prompt' as string | null,
    previousView: { current: null }, mounted: { current: false }, recalledPrompt: { current: null },
    appliedPrefill: { current: null }, switchingSend: { current: false }, externalSend: { current: null }, sendInFlight: { current: false },
    api: { invoke: (channel: string, id: string) => channel === 'chat.snapshot' ? new Promise(resolve => requests.push({ id, resolve })) : Promise.resolve({}) },
    setSnapshot: (update: typeof first | null | ((current: typeof first | null) => typeof first | null)) => {
      context.snapshot = typeof update === 'function' ? update(context.snapshot) : update
    },
    setDraftSubmission: (text: string | null) => { context.draftSubmission = text },
    setError() {}, setSwitchTo() {}, setCodexRemoteOpen() {}, setCommandMenuOpen() {}, setInput() {}, setSending() {},
    setLeadUsagePrompt() {}, setLeadSwitching() {}, setPendingSend() {}, setEffort() {}, setSendNowMessage() {}, setSendingId() {}, setTeamMode() {}, takePrefill: () => '', sameTranscriptMessages: () => true
  }
  const open = new Function('context', `with (context) { return (conversationId, conversationViewKey) => {
    const awaitingDraftSnapshot = !!draftSubmission;
    ${stripTypeScriptTypes(setup + refresh)}
    return refresh();
  } }`)(context)
  const provisional = open('provisional', 'provisional')
  requests.shift()!.resolve(first)
  await provisional
  assert.equal(context.snapshot, first)
  assert.equal(context.draftSubmission, null)

  const rekeyed = open('official', 'provisional')
  assert.equal(context.snapshot, first)
  const request = requests.shift()!
  assert.equal(request.id, 'official')
  request.resolve({ ...first, version: 2 })
  await rekeyed
  assert.equal(context.snapshot?.version, 2)

  const switched = open('other', 'other')
  assert.equal(context.snapshot, null)
  requests.shift()!.resolve({ version: 0, messages: [] })
  await switched
})

test('messenger buffers follow the view across rekeys and isolate projects, rooms and new drafts', () => {
  const source = app.slice(app.indexOf('  const conversationKey ='), app.indexOf('  }, [composerKey])') + '  }, [composerKey])'.length)
  const buffers = new Map<string, ChatComposerBuffer>()
  const aliases = new Map<string, string>()
  const open = new Function('context', `with (context) { return (draftProject, id, messengerRoom) => {
    const conversation = id && { projectId: draftProject, id }
    ${stripTypeScriptTypes(source)}
    return composerBuffer
  } }`)({
    advanced: false, ChatComposerBuffer, composerBuffers: { current: buffers },
    useMemo: (read: () => unknown) => read(), useState: () => [null, () => undefined], useRef: (current: unknown) => ({ current }), viewKey: (id: string) => aliases.get(id) ?? id
  })
  const original = open('p', 'first')
  original.write('input', 'unsent')
  original.write('attachments', [{ name: 'image.png' }])
  aliases.set('official', 'first')
  aliases.set('remote', 'first')
  aliases.set('lead', 'first')
  aliases.set('remote', 'former-session-1')
  assert.equal(open('p', 'lead'), original)
  assert.equal(open('p', 'official').read().attachments[0].name, 'image.png')
  assert.equal(open('p', 'remote').read().input, '')
  assert.equal(open('other', 'lead').read().input, '')
  assert.equal(open('p', 'other').read().input, '')
  open('p', null).write('input', 'new')
  assert.equal(open('p', null, { id: 'schedule' }).read().input, '')
  assert.equal(open('p', null).read().input, 'new')
})

test('main window drafts belong to the conversation, and to the tab only before a conversation exists', () => {
  const source = app.slice(app.indexOf('  const conversationKey ='), app.indexOf('  }, [composerKey])') + '  }, [composerKey])'.length)
  const buffers = new Map<string, ChatComposerBuffer>()
  const emptyChatTab = { id: 'empty' }
  const open = new Function('context', `with (context) { return (selectedChatTab, id) => {
    const conversation = id && { projectId: 'p', id }
    ${stripTypeScriptTypes(source)}
    return composerBuffer
  } }`)({
    advanced: true, draftProject: 'p', messengerRoom: null, emptyChatTab, ChatComposerBuffer, composerBuffers: { current: buffers },
    useMemo: (read: () => unknown) => read(), useState: () => [null, () => undefined], useRef: (current: unknown) => ({ current }), viewKey: (id: string) => id
  })
  open({ id: 'tab-1' }, 'a').write('input', 'unsent')
  assert.equal(open({ id: 'tab-2' }, 'b').read().input, '')
  assert.equal(open({ id: 'tab-3' }, 'a').read().input, 'unsent')
  open({ id: 'tab-1' }, null).write('input', 'new')
  assert.equal(open({ id: 'tab-2' }, null).read().input, '')
  assert.equal(open({ id: 'tab-1' }, null).read().input, 'new')
  assert.equal(open(emptyChatTab, null), undefined)
})

/** App.tsx의 미니 글 자리·새 대화·startWith·보낸 뒤 처리를 그대로 꺼내, 렌더링마다 다시 읽는 화면처럼 돌린다 */
function miniDrafts() {
  const slots = app.slice(app.indexOf('  const conversationKey ='), app.indexOf('  }, [composerKey])') + '  }, [composerKey])'.length)
  const line = (start: string) => app.slice(app.indexOf(start), app.indexOf('\n', app.indexOf(start)))
  const openConversation = app.slice(app.indexOf('  const openMiniConversation ='), app.indexOf('  const newMiniConversation ='))
  const openRoom = app.slice(app.indexOf('  const openMessengerRoom ='), app.indexOf('  // 모드에 들어갈 때:'))
  const start = app.slice(app.indexOf('  function startWith('), app.indexOf('  useEffect(', app.indexOf('  function startWith(')))
  const created = app.slice(app.indexOf('    onCreated: c => {'), app.indexOf('\n  } : null\n  const basicEmpty'))
  const buffers = new Map<string, ChatComposerBuffer>()
  const states: unknown[] = [], refs: { current: unknown }[] = []
  let cursor = 0, refCursor = 0
  const context = {
    advanced: false, draftProject: 'p', conversation: null as { id: string; projectId: string } | null, messengerRoom: null as { id: string } | null,
    ChatComposerBuffer, composerBuffers: { current: buffers }, viewKey: (id: string) => id, pending: null as { text: string } | null,
    draftPanelKey: 'empty', draftPanelKeys: { current: new Map() }, setDraftPanelNumber() {}, restoreSeq: { current: 0 },
    useMemo: (read: () => unknown) => read(),
    useRef: (current: unknown) => refs[refCursor++] ??= { current },
    useState: (initial: unknown) => { const at = cursor++; if (!(at in states)) states[at] = initial; return [states[at], (value: unknown) => { states[at] = value }] },
    mini: { reset() {}, open() {} }, setRoom() {}, setMiniPending: (value: { text: string } | null) => { context.pending = value },
    setMessengerRoom: (value: { id: string } | null) => { context.messengerRoom = value },
    setConversation: (value: { id: string; projectId: string } | null) => { context.conversation = value },
    pick: async (value: { id: string; projectId: string } | null, beforeShow?: () => void): Promise<boolean> => { beforeShow?.(); context.conversation = value; return true },
    roomForCreated: async (_room: unknown, _project: string, id: string) => ({ id: 'room-' + id }), onError: (message: string) => assert.fail(message), errText: String
  }
  const render = new Function('context', `with (context) { return () => {
    ${stripTypeScriptTypes([slots, openConversation, line('  const newMiniConversation ='), openRoom, start].join('\n'))}
    return { composerBuffer, newMiniConversation, openMiniConversation, openMessengerRoom, startWith, ${created} }
  } }`)(context) as () => {
    composerBuffer: ChatComposerBuffer; newMiniConversation(): void; startWith(text: string, send?: boolean, make?: boolean): void
    openMiniConversation(c: object, room?: object): Promise<boolean>; openMessengerRoom(room: object, c: null): void; onCreated(c: object): void
  }
  return { context, buffers, view: () => { cursor = 0; refCursor = 0; return render() } }
}

test('mini chats started with a text leave the unsent new chat alone', async () => {
  for (const [field, value] of [['input', 'A'], ['attachments', [{ name: 'a.png' }]], ['making', '']] as const) {
    const { context, buffers, view } = miniDrafts()
    view().newMiniConversation()
    const a = view().composerBuffer
    a.write(field, value as never)
    view().startWith('B', true)
    const b = view().composerBuffer
    assert.notEqual(b, a)
    assert.deepEqual(b.read(), new ChatComposerBuffer().read())
    b.write('input', 'B')
    view().onCreated({ id: 'sent', projectId: 'p' })
    await new Promise(setImmediate)
    assert.equal(view().composerBuffer, b)
    assert.equal(context.messengerRoom?.id, 'room-sent')
    view().newMiniConversation()
    assert.equal(view().composerBuffer, a)
    assert.deepEqual(a.read()[field], value)
    assert.equal(buffers.size, 2)
  }
})

test('unsent started chats stay reachable from New chat and empty ones are dropped', async () => {
  const { buffers, view } = miniDrafts()
  view().newMiniConversation()
  const a = view().composerBuffer
  a.write('input', 'A')
  view().startWith('B', true)
  const b = view().composerBuffer
  b.write('input', 'B')
  await view().openMiniConversation({ id: 'other', projectId: 'p' }, { id: 'room-other' })
  assert.equal(view().composerBuffer.read().input, '')
  view().openMessengerRoom({ id: 'schedule' }, null)
  const schedule = view().composerBuffer
  assert.equal(schedule.read().input, '')
  schedule.write('input', 'S')
  view().newMiniConversation()
  assert.equal(view().composerBuffer, a)
  a.write('input', '')
  view().newMiniConversation()
  assert.equal(view().composerBuffer, b)
  b.write('input', '')
  for (let i = 0; i < 5; i++) { view().startWith('dropped'); view() }
  view().newMiniConversation()
  assert.equal(view().composerBuffer, a)
  assert.deepEqual([...buffers.keys()].filter(key => key.includes('"start"')), [])
  view().openMessengerRoom({ id: 'schedule' }, null)
  assert.equal(view().composerBuffer, schedule)
})

test('a fixed mini lead is dropped only when signed out or not installed', () => {
  const fields = readFileSync(new URL(renderer + 'messenger/MessengerSettingsFields.tsx', import.meta.url), 'utf8')
  const find = app.match(/rows\.find\((r => r\.account\.id === fixedLead .*)\)\n/)![1]
  const usable = new Function('fixedLead', `return ${find}`)('x')
  const listed = new Function(`return ${fields.match(/rows\.filter\((row => .*)\)\r?\n/)![1]}`)()
  for (const [installed, login, expected] of [[true, 'ok', true], [true, 'unknown', true], [true, 'logged_out', false], [false, 'unknown', false]] as const) {
    const row = { account: { id: 'x' }, installed, login }
    assert.equal(usable(row), expected)
    assert.equal(listed(row), expected)
  }
})
