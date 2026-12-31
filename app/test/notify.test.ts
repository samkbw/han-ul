import './helpers/i18n'
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { events } from '../src/main/events'
import { Notifier, short, type NotifyDeps } from '../src/main/notify/notifier'
import { plainText } from '../src/main/notify/plainText'
import { fixture, waitFor } from './fakes'

let notifier: Notifier | undefined
afterEach(() => { notifier?.stop(); notifier = undefined })

function setup(over: Partial<NotifyDeps> = {}) {
  const shown: { title: string; body: string; click: () => void }[] = []
  const opened: (string | undefined)[] = []
  const timers: { fn: () => void; at: number; dead: boolean }[] = []
  const clock = { t: 100000 }
  const state = { enabled: true, active: false }
  const activity = { leads: 0, workers: 0, questions: 0, queued: 0 }
  const deps: NotifyDeps = {
    enabled: () => state.enabled, seen: () => state.active,
    activity: () => activity,
    show: (n, click) => { shown.push({ ...n, click }); return true },
    conversationTitle: id => `대화-${id}`, accountName: id => ({ w1: '정리 담당', w2: 'Claude' })[id], leadName: () => '내 비서', conversationOfSession: s => (s === 's1' ? 'c1' : undefined),
    open: id => { opened.push(id) }, now: () => clock.t,
    later: (fn, ms) => { const t = { fn, at: clock.t + ms, dead: false }; timers.push(t); return () => { t.dead = true } },
    ...over
  }
  notifier = new Notifier(deps); notifier.start()
  const advance = (ms: number) => { clock.t += ms; for (const t of timers) if (!t.dead && t.at <= clock.t) { t.dead = true; t.fn() } }
  return { shown, opened, state, activity, advance }
}
const ANSWER = '**끝났습니다.**\n\n- 하나\n- 둘'
const turn = (conversationId: string, status: 'done' | 'error' | 'cancelled' = 'done', answer: string | undefined = ANSWER) => events.emit('turn.finished', { conversationId, status, answer })
const permission = (id: string, sessionId = 'zz') => events.emit('permission.requested', { id, provider: 'claude', accountId: 'a', sessionId, kind: 'command', tool: 'Bash', detail: 'npm test', raw: {} })

test('창이 앞에 있으면 알리지 않는다', () => {
  const s = setup(); s.state.active = true
  turn('c1'); s.advance(0); assert.equal(s.shown.length, 0)
})
test('팀원 사용량에 따른 선택 대기은 창이 앞에 있어도 알리고 알림 설정을 따른다', () => {
  const s = setup()
  s.state.active = true
  notifier!.usageSolo('c1', 87)
  turn('c1')
  s.advance(0)
  assert.equal(s.shown.length, 1)
  assert.match(s.shown[0].title, /사용 방식 선택/)
  assert.match(s.shown[0].body, /모든 팀원의 사용량이 87% 이상/)
  assert.doesNotMatch(s.shown[0].body, /keep_team/)
  s.shown[0].click()
  assert.deepEqual(s.opened, ['c1'])
  s.state.enabled = false
  notifier!.usageSolo('c1', 87)
  assert.equal(s.shown.length, 1)
})
test('총괄 답, 워커 끝·실패·질문, 권한 확인 문구', () => {
  const s = setup()
  turn('c1'); s.advance(0); assert.deepEqual([s.shown[0].title, s.shown[0].body], ['내 비서의 답변이 왔습니다', '끝났습니다. 하나 둘'])
  events.emit('task.finished', { conversationId: 'c2', taskId: 't', status: 'done', title: '정리', accountId: 'w1' })
  events.emit('task.finished', { conversationId: 'c3', taskId: 't', status: 'error', title: '정리', accountId: 'w2' })
  s.activity.questions = 1 // 답하지 않은 질문이 남아 있다
  events.emit('task.finished', { conversationId: 'c4', taskId: 't', status: 'question', title: '정리', question: '어느 폴더에 둘까요?' })
  events.emit('task.finished', { conversationId: 'c5', taskId: 't', status: 'cancelled', title: '정리' })
  permission('p')
  s.advance(0)
  assert.deepEqual(s.shown.slice(1).map(n => n.body), ['대화-c2: 정리 담당의 작업이 끝났습니다: 정리', '대화-c3: Claude 작업 실패: 정리', '대화-c4: 팀원 질문: 어느 폴더에 둘까요?', '권한 요청 · 리드(a) · Bash'])
})
test('같은 대화는 5초에 한 번, 마지막 것만 남는다', () => {
  const s = setup()
  turn('c1'); s.advance(0)
  events.emit('task.finished', { conversationId: 'c1', taskId: 't', status: 'done', title: 'A' })
  events.emit('task.finished', { conversationId: 'c1', taskId: 't', status: 'done', title: 'B', accountId: 'w1' })
  assert.equal(s.shown.length, 1)
  s.advance(4999); assert.equal(s.shown.length, 1)
  s.advance(1); assert.deepEqual(s.shown.map(n => n.body), ['끝났습니다. 하나 둘', 'B'])
  assert.equal(s.shown[1].title, '정리 담당의 작업이 끝났습니다')
  events.emit('task.finished', { conversationId: 'c2', taskId: 't', status: 'done', title: 'C' })
  s.advance(0)
  assert.equal(s.shown.length, 3) // 다른 대화는 따로 센다
})
test('완료 이벤트 뒤 대기열이 남으면 아직 진행 중이라 알리지 않는다', () => {
  const s = setup()
  events.emit('task.finished', { conversationId: 'c1', taskId: 't', status: 'done', title: '정리' })
  assert.equal(s.shown.length, 0)
  s.activity.queued = 1
  s.advance(0)
  assert.equal(s.shown.length, 0)
})
test('진행 중인 중간 완료는 알리지 않고 모두 끝나면 알린다', () => {
  const s = setup()
  Object.assign(s.activity, { leads: 1, workers: 2 })
  turn('c1'); s.advance(0)
  assert.equal(s.shown.length, 0)
  turn('c1')
  Object.assign(s.activity, { leads: 0, workers: 0 })
  s.advance(5000)
  assert.equal(s.shown[0].title, '내 비서의 답변이 왔습니다')
})
test('고급 모드 탭의 완료 알림은 다른 탭에서 진행 중인 작업과 무관하다', () => {
  const s = setup({ tabRunning: id => id === 'finished' ? false : id === 'working' ? true : undefined })
  s.activity.workers = 1
  turn('working'); turn('basic'); turn('finished'); s.advance(0)
  assert.deepEqual(s.shown.map(note => note.body), ['끝났습니다. 하나 둘'])
  s.shown[0].click()
  assert.deepEqual(s.opened, ['finished'])
})
test('닫힌 탭의 권한 요청은 한울 알림만 보내고 맡긴 대화로 연다', () => {
  let tabVisible = false
  const s = setup({
    seen: () => true, tabSeen: () => tabVisible,
    room: () => ({ title: '메신저 방', open: () => assert.fail('탭 알림은 메신저 방을 열지 않는다.') })
  })
  const request = { provider: 'claude', accountId: 'worker', accountName: 'Claude 작업용', taskTitle: '문서 확인', sessionId: 'worker', kind: 'command', tool: 'Bash', detail: '확인',
    raw: {}, conversationId: 'dispatch-chat', tabScoped: true } as const
  events.emit('permission.requested', { ...request, id: 'closed' })
  turn('dispatch-chat', 'cancelled') // 리드를 멈춰도 팀원의 요청은 살아 있다.
  s.advance(0)
  assert.deepEqual(s.shown.map(note => note.body), ['대화-dispatch-chat: 권한 요청 · 팀원(Claude 작업용) · 문서 확인 · Bash'])
  s.shown[0].click()
  assert.deepEqual(s.opened, ['dispatch-chat'])
  events.emit('permission.requested', { ...request, id: 'selected' })
  tabVisible = true
  s.advance(0)
  assert.equal(s.shown.length, 1)
})

test('답한 권한은 다른 대화에 미응답 요청이 있어도 알리지 않는다', () => {
  const s = setup({ tabSeen: () => false })
  const request = { provider: 'codex', accountId: 'lead', sessionId: 'lead-session', kind: 'command', tool: 'shell',
    detail: '확인', raw: {}, tabScoped: true } as const
  events.emit('permission.requested', { ...request, id: 'answered', conversationId: 'first' })
  events.emit('permission.requested', { ...request, id: 'pending', conversationId: 'second' })
  events.emit('permission.answered', { id: 'answered', answer: 'allow', reason: 'user' })
  s.advance(0)
  assert.deepEqual(s.shown.map(note => note.body), ['대화-second: 권한 요청 · 리드(lead) · shell'])
})
test('다른 대화의 워커 질문과 권한 요청도 진행 중보다 먼저 표시한다', () => {
  const s = setup()
  Object.assign(s.activity, { leads: 1, questions: 1 })
  turn('c1'); s.advance(0)
  assert.equal(s.shown[0].title, '❗ 확인 필요')
  s.activity.questions = 0
  s.state.active = true
  permission('p1', 's1'); permission('p2')
  s.state.active = false
  events.emit('permission.answered', { id: 'p1', answer: 'allow', reason: 'user' })
  turn('c2'); s.advance(0)
  assert.equal(s.shown[1].title, '❗ 확인 필요')
  events.emit('permission.answered', { id: 'p2', answer: 'deny', reason: 'timeout' })
  turn('c3'); s.advance(0)
  assert.equal(s.shown.length, 2)
})
test('실제 대화 서비스는 여러 대화의 리드와 워커를 합산한다', async () => {
  const f = fixture()
  try {
    const conversations = f.createService()
    const first = conversations.create(f.project.id, '첫 대화', 'claude')
    const second = conversations.create(f.project.id, '둘째 대화', 'codex')
    conversations.send(first.id, '첫 질문')
    conversations.send(second.id, '둘째 질문')
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length && !!f.adapters.codex.sessions[0]?.sent.length)
    const { taskIds: [taskId] } = conversations.orchestra.dispatch(first.id, [{ title: '확인', prompt: '읽기 전용으로 확인해 주세요.', files: [], readOnly: true, worker: 'codex' }])
    assert.equal(conversations.notificationActivity().leads, 2)
    assert.equal(conversations.notificationActivity().workers, 1)
    await conversations.orchestra.cancel(first.id, taskId)
    assert.equal(conversations.notificationActivity().workers, 0)
  } finally { await f.cleanup() }
})
test('취소한 턴은 알리지 않고 기다리던 알림도 버린다', () => {
  const s = setup()
  turn('c1', 'cancelled'); assert.equal(s.shown.length, 0)
  turn('c1'); s.advance(0)
  turn('c1'); turn('c1', 'cancelled'); s.advance(6000)
  assert.equal(s.shown.length, 1)
})
test('설정을 끄면 알리지 않는다', () => {
  const s = setup(); s.state.enabled = false
  turn('c1'); s.advance(0); assert.equal(s.shown.length, 0)
})
test('기다리는 사이 창으로 돌아오면 보내지 않는다', () => {
  const s = setup()
  turn('c1'); s.advance(0)
  turn('c1'); s.state.active = true; s.advance(5000)
  assert.equal(s.shown.length, 1)
})
test('알림을 누르면 그 대화를 연다', () => {
  const s = setup()
  turn('c9'); s.advance(0); s.shown[0].click(); assert.deepEqual(s.opened, ['c9'])
  permission('p'); s.advance(0)
  s.shown[1].click(); assert.deepEqual(s.opened, ['c9', undefined])
})
test('본문은 80자를 넘지 않는다', () => {
  assert.equal(short('가'.repeat(200)).length, 80)
  const s = setup()
  s.activity.questions = 1
  events.emit('task.finished', { conversationId: 'c1', taskId: 't', status: 'question', question: '긴'.repeat(300) })
  s.advance(0)
  assert.ok(s.shown[0].body.length <= 80)
})
test('실패는 다른 작업이 남아 있어도 바로 알리고, 보고 있는 대화는 알리지 않는다', () => {
  const s = setup({ seen: id => id === 'seen' })
  Object.assign(s.activity, { leads: 1 })
  events.emit('task.finished', { conversationId: 'c1', taskId: 't', status: 'error', title: '정리' })
  s.advance(0)
  assert.equal(s.shown[0].title, '⚠️ 작업 실패')
  Object.assign(s.activity, { leads: 0 })
  turn('seen'); s.advance(0)
  assert.equal(s.shown.length, 1)
})
test('급한 알림은 묶음 대기 없이 바로 보내고, 보내기 전에 답한 권한 요청은 알리지 않는다', () => {
  const s = setup()
  turn('c1'); s.advance(0); assert.equal(s.shown.length, 1)
  s.advance(1000)
  events.emit('task.finished', { conversationId: 'c1', taskId: 't', status: 'error', title: '정리' })
  s.advance(0); assert.equal(s.shown[1].title, '⚠️ 작업 실패')
  permission('p9', 's1')
  events.emit('permission.answered', { id: 'p9', answer: 'allow', reason: 'user' })
  s.advance(0); assert.equal(s.shown.length, 2)
})

test('메신저 방 대화는 메시지 카드(방 제목·답 미리보기)로 알리고 누르면 그 방을 연다', () => {
  const rooms: string[] = []
  const room = (id: string) => id === 'm1' ? { title: '회의 준비', open: () => { rooms.push(id) } } : undefined
  const s = setup({ room })
  s.activity.leads = 1 // 다른 작업이 진행 중이어도 메시지 카드는 보낸다
  turn('m1', 'done', '자료를 **정리**했습니다'); s.advance(0)
  assert.deepEqual(s.shown.map(n => [n.title, n.body]), [['회의 준비', '자료를 정리했습니다']])
  s.shown[0].click(); assert.deepEqual(rooms, ['m1']); assert.deepEqual(s.opened, [])
  s.state.active = true; turn('m1'); s.advance(10000); assert.equal(s.shown.length, 1) // 보고 있으면 없음
  s.state.active = false; s.activity.leads = 0
  turn('c1'); s.advance(10000); assert.equal(s.shown[1].title, '내 비서의 답변이 왔습니다') // 본창 대화는 작업 카드
})

test('알림 창 충돌이나 닫힘 뒤 새 창에는 새 카드만 보낸다', () => {
  const { EventEmitter } = require('node:events')
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} })
  const sent: string[][] = []
  const windows: FakeWindow[] = []
  class FakeWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      send(_channel: string, items: { title: string }[]) { sent.push(items.map(item => item.title)) }
    })
    constructor() { super(); windows.push(this) }
    loadFile() {}
    loadURL() {}
    isDestroyed() { return false }
    destroy() {}
  }
  const popup = require.resolve('../src/main/notify/popup')
  const saved = new Map<string, NodeModule | undefined>([[popup, require.cache[popup]]])
  function stub(path: string, exports: object) {
    const id = require.resolve(path)
    saved.set(id, require.cache[id])
    require.cache[id] = { ...module, id, loaded: true, exports } as NodeModule
  }
  try {
    stub('electron', { BrowserWindow: FakeWindow, ipcMain })
    stub('../src/main/display', { effectiveTheme: () => 'sky' })
    stub('../src/main/notify/windowsHistory', { recordWindowsNotice() {} })
    delete require.cache[popup]
    const { initNotices, showNotice } = require(popup)
    const { NOTICE_READY } = require('../src/shared/notice')
    initNotices({})
    const show = (title: string) => assert.ok(showNotice({ title, body: '' }, () => {}))
    show('이전')
    windows[0].webContents.emit('render-process-gone', {}, { reason: 'crashed' })
    show('새 알림')
    windows[0].emit('closed')
    ipcMain.emit(NOTICE_READY, { sender: windows[1].webContents })
    windows[1].emit('closed')
    show('다음')
    ipcMain.emit(NOTICE_READY, { sender: windows[2].webContents })
    assert.deepEqual(sent, [['새 알림'], ['다음']])
  } finally {
    for (const [id, entry] of saved) {
      if (entry) require.cache[id] = entry
      else delete require.cache[id]
    }
  }
})

test('답변 글 없이 끝난 턴은 작업이 끝났다고 대화 제목으로 알린다', () => {
  const s = setup({ room: id => id === 'm1' ? { title: '회의 준비', open: () => {} } : undefined })
  const finish = (conversationId: string, answer?: string) => events.emit('turn.finished', { conversationId, status: 'done', answer })
  finish('c1'); finish('c2', '![](capture.png)'); finish('m1'); s.advance(0)
  assert.deepEqual(s.shown.map(n => [n.title, n.body]), [
    ['내 비서의 작업이 끝났습니다', '대화-c1'], ['내 비서의 작업이 끝났습니다', '대화-c2'], ['회의 준비', '내 비서의 작업이 끝났습니다']
  ])
})

test('알림 글은 표의 칸·겹친 목록·강제 줄바꿈을 띄우고 한 단어 안의 꾸밈은 붙여 둔다', () => {
  assert.equal(plainText('| 이름 | 상태 |\n| --- | :-: |\n| **가** | ~~완료~~ |'), '이름 상태 가 완료')
  assert.equal(plainText('- 하나\n  - 둘\n    1. 셋\n- [x] 넷'), '하나 둘 셋 넷')
  assert.equal(plainText('첫 줄  \n둘째 줄\\\n셋째 줄'), '첫 줄 둘째 줄 셋째 줄')
  assert.equal(plainText('한**글**자와 [링](https://a.b)크, `코드`를'), '한글자와 링크, 코드를')
  assert.equal(plainText('![](a.png)\n\n---'), '')
})
