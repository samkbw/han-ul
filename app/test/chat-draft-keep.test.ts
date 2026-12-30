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
  const moveDraft = app.slice(app.indexOf('  const moveDraft ='), app.indexOf('  const composerKey ='))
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
    setDraftLeads: () => undefined,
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
    useMemo: (read: () => unknown) => read(), viewKey: (id: string) => aliases.get(id) ?? id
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
    useMemo: (read: () => unknown) => read(), viewKey: (id: string) => id
  })
  open({ id: 'tab-1' }, 'a').write('input', 'unsent')
  assert.equal(open({ id: 'tab-2' }, 'b').read().input, '')
  assert.equal(open({ id: 'tab-3' }, 'a').read().input, 'unsent')
  open({ id: 'tab-1' }, null).write('input', 'new')
  assert.equal(open({ id: 'tab-2' }, null).read().input, '')
  assert.equal(open({ id: 'tab-1' }, null).read().input, 'new')
  assert.equal(open(emptyChatTab, null), undefined)
})
