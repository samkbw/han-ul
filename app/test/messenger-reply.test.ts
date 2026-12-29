import { stripTypeScriptTypes } from 'node:module'
import './helpers/i18n'
import { t } from '../src/shared/i18n'
import { initI18n } from '../src/shared/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { scheduleReply, splitScheduleReply } from '../src/shared/messenger'

test('공식 기록의 알림 인용과 사용자 본문을 각각 복원한다', () => {
  const text = '테스트\n[일정 알림] 사용자가 쓴 줄'
  const items = [{ title: '1차 배포' }, { title: '사내패키지\n개발' }]
  assert.deepEqual(splitScheduleReply(scheduleReply(items, text)), { alerts: items.map(a => a.title), text })
  assert.deepEqual(splitScheduleReply(scheduleReply(items.slice(0, 1), text)), { alerts: ['1차 배포'], text })
  assert.equal(scheduleReply([], text), text)
})

test('English replies and Korean history use stable markers', async () => {
  await initI18n('en')
  try {
    const reply = scheduleReply([{ title: 'Review' }], 'Start')
    assert.equal(reply, '[Han-ul schedule alerts] ["Review"]\nStart')
    assert.deepEqual(splitScheduleReply('[한울 일정 알림] ["회의"]\n시작'), { alerts: ['회의'], text: '시작' })
    await initI18n('ko')
    assert.deepEqual(splitScheduleReply(reply), { alerts: ['Review'], text: 'Start' })
  } finally {
    await initI18n('ko')
  }
})

test('기존 공식 기록과 일반 메시지 표시', () => {
  assert.deepEqual(splitScheduleReply('[일정 알림] 첫째\n[일정 알림] 둘째\n테스트'), { alerts: ['첫째', '둘째'], text: '테스트' })
  assert.deepEqual(splitScheduleReply('일반 대화'), { alerts: [], text: '일반 대화' })
  assert.deepEqual(splitScheduleReply('[한울 일정 알림] 잘못된 형식\n테스트'), { alerts: [], text: '[한울 일정 알림] 잘못된 형식\n테스트' })
})


test('목록과 방 머리줄의 새 창 열기는 같은 IPC를 사용한다', () => {
  const list = readFileSync(new URL('../src/renderer/src/messenger/Messenger.tsx', import.meta.url), 'utf8')
  const row = readFileSync(new URL('../src/renderer/src/components/ConversationRow.tsx', import.meta.url), 'utf8')
  const app = readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8')
  const actions = readFileSync(new URL('../src/renderer/src/messenger/roomActions.ts', import.meta.url), 'utf8')
  assert.match(actions, /export function openRoomWindow[\s\S]*?api\.invoke\('window\.openRoom', id\)/)
  assert.match(app, /onNewWindow:[\s\S]*?openRoomWindow\(id\)/)
  assert.match(list, /const onNewWindow = \(\) => \{[\s\S]*?openRoomWindow\(room\.id\)/)
  assert.match(list, /<ConversationRow[^>]*onNewWindow=\{onNewWindow\}/)
  assert.match(list, /<RoomMenuRow[^>]*onNewWindow=\{onNewWindow\}/)
  assert.match(list, /roomAction\.run\(\)[\s\S]*?onNewWindow\(\) \}\}>\{t\('messenger:openWindow'\)\}/)
  assert.match(row, /roomAction\.run\(\)[\s\S]*?onNewWindow\(\) \}\}>\{t\('chat:openInWindow'\)\}[\s\S]*?t\('chat:remove'\)/)
  assert.deepEqual([t('chat:openInWindow'), t('chat:remove')], ['새 창으로 열기', '삭제'])
  assert.doesNotMatch(list, /api\.invoke\('window\.openRoom'/)
})

test('일정 제안은 전송 결과를 기다리고 미전송이면 started를 저장하지 않는다', () => {
  const source = (file: string) => readFileSync(new URL('../src/renderer/src/' + file + '.tsx', import.meta.url), 'utf8')
  assert.match(source('App'), /return sendText\.current\(text\)/)
  assert.match(source('messenger/SuggestionCard'), /!await onProceed['"\s\S]*?return\s+setState\(await request\(action\)\)/)
})

function suggestionSend(provider: 'claude' | 'codex', fail = false) {
  const panel = readFileSync(new URL('../src/renderer/src/components/ChatPanel.tsx', import.meta.url), 'utf8')
  const part = (from: string, to: string) => panel.slice(panel.indexOf(from), panel.indexOf(to, panel.indexOf(from)))
  const source = part('  const draftInput = input', '  const canType =') +
    part('  const runExternal =', '  function addonInComposer')
  const noop = () => {}
  const calls: string[] = []
  let dispose = noop
  let start!: (text: string) => Promise<boolean>
  type Prompt = null | { submitted?: { text: string } }
  const ctx = {
    useLayoutEffect(effect: () => void | (() => void)) { const cleanup = effect(); if (cleanup) dispose = cleanup },
    useRef: (current: unknown) => ({ current }), useState: () => [null, noop],
    sendText: {}, useImperativeHandle(_: unknown, create: () => typeof start) { start = create() },
    chatRoot: { current: { getClientRects: () => [1] } }, input: '', attachments: [], making: null,
    prompt: 'lead', leadUsagePrompt: null as Prompt, leadUsageBanner: null,
    setLeadUsagePrompt(value: Prompt) { ctx.leadUsagePrompt = value },
    mounted: { current: true }, appliedPrefill: { current: {} }, switchingSend: { current: false }, sendInFlight: { current: false },
    conversationId: 'c', sessionId: 's', commandProvider: provider, leadProvider: provider,
    snapshot: {}, conversation: null, workerView: false, draft: null, mini: null, composerBuffer: undefined,
    transitionLocked: false, attaching: false, changingPermission: false, ideContextAvailable: false,
    commands: [], rcCommands: [], opensPluginsSettings: noop, opensMcpSettings: noop, hanulAction: noop,
    setLeadUsageBanner: noop, setSending: noop, setError: noop, setInput: noop, setSnapshot: noop, setMaking: noop,
    setAttachments: noop, setPendingSend: noop, setHasNewContent: noop, refocusInput: false, followsLatest: {},
    inputRef: {}, chatBody: {}, refreshRef: { current: async () => {} }, composeAddon: (text: string) => text,
    errText: String, api: { async invoke(_: string, id: string, text: string) {
      calls.push(text)
      if (fail && calls.length === 2) throw new Error('전송 실패')
      return calls.length === 1 ? { id, sent: false, notice: {} } : { id, sent: true }
    } }
  }
  const handlers = new Function('context', 'with(context){' + stripTypeScriptTypes(source) +
    '; return { choose: () => chooseLeadUsage("keep"), cancel: () => closeLeadUsage() } }')(ctx)
  const result = start('일정 진행')
  return { ...handlers, ctx, calls, result, dispose: () => dispose() }
}

for (const end of ['choose', 'cancel', 'dispose'] as const) {
  test('일정 제안은 사용량 안내가 끝날 때까지 기다린다 - ' + end, async () => {
    const flow = suggestionSend(end === 'choose' ? 'codex' : 'claude')
    let settled = false
    void flow.result.then(() => { settled = true })
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(settled, false)
    assert.equal(flow.ctx.leadUsagePrompt?.submitted?.text, '일정 진행')
    flow[end]()
    assert.equal(await flow.result, end === 'choose')
    assert.deepEqual(flow.calls, end === 'choose' ? ['일정 진행', '일정 진행'] : ['일정 진행'])
  })
}

test('일정 제안은 안내에서 선택 후 전송 오류가 나면 실패로 끝난다', async () => {
  const flow = suggestionSend('claude', true)
  await new Promise<void>(resolve => setImmediate(resolve))
  flow.choose()
  assert.equal(await flow.result, false)
  assert.equal(flow.calls.length, 2)
})

test('일정 제안은 보내는 중에 화면을 떠나도 실제 전송 결과로 끝난다', async () => {
  const flow = suggestionSend('claude')
  await new Promise<void>(resolve => setImmediate(resolve))
  flow.choose()
  flow.ctx.mounted.current = false
  flow.dispose()
  assert.equal(await flow.result, true)
  assert.equal(flow.calls.length, 2)
})
