import './helpers/i18n'
// Claude 되돌리기: 공식 rewind_files(rewindFiles)·forkSession만 쓰고, 화면은 Claude 사용자 메시지에만 보인다
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import type { SpawnCli } from '../src/main/adapters/process'
import { forkPoint } from '../src/main/sessions/fork'
import { rewindUnsupported } from '../src/main/conversation/rewind'
import { setSessionService, sessionService } from '../src/main/transcript/sessions'
import { canRewind, hideRewind, rewindActions, rewindReady, rewindSummary, setPrefill, takePrefill } from '../src/renderer/src/rewind'
import type { Message, RewindFilesResult } from '../src/shared/ipc-types'
import { fixture, waitFor } from './fakes'

class FakeChild extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough()
  exitCode: number | null = null; signalCode: string | null = null
  sent: any[] = []
  onWrite: (m: any) => void = () => undefined
  stdin = new Writable({ write: (chunk, _e, done) => {
    for (const line of String(chunk).trim().split('\n')) { const m = JSON.parse(line); this.sent.push(m); queueMicrotask(() => this.onWrite(m)) }
    done()
  } })
  emitMessage(m: unknown): void { this.stdout.write(JSON.stringify(m) + '\n') }
  kill(): boolean { this.exitCode = 0; this.emit('exit', 0, null); return true }
  asChild(): ChildProcessWithoutNullStreams { return this as unknown as ChildProcessWithoutNullStreams }
}

const msg = (over: Partial<Message>): Message => ({ id: 'u1', role: 'user', kind: null, text: 'hi', accountId: 'a', provider: 'claude', sessionId: 'current', createdAt: 0, ...over })

test('Claude 세션은 공식 SDK처럼 파일 체크포인트를 켜고, rewindFiles는 공식 rewind_files 제어 요청(dryRun 포함)을 보낸다', async () => {
  const child = new FakeChild()
  const envs: (NodeJS.ProcessEnv | undefined)[] = []
  const spawn: SpawnCli = (_bin, _args, _acc, _cwd, env) => { envs.push(env); return child.asChild() }
  child.onWrite = m => {
    if (m.type !== 'control_request') return
    if (m.request.subtype === 'initialize') child.emitMessage({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })
    if (m.request.subtype === 'rewind_files') child.emitMessage({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id,
      response: m.request.dry_run ? { canRewind: true, filesChanged: ['C:\\p\\hello.txt'], insertions: 1, deletions: 2 } : { canRewind: true, skippedLinks: 0 } } })
  }
  const session = await new ClaudeAdapter(spawn).open({ acc: { id: 'a', provider: 'claude', name: 'C', home: 'C:\\h\\.claude' }, cwd: 'C:\\p', role: 'lead', instructions: '' })
  assert.equal(envs[0]?.CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING, 'true')
  assert.deepEqual(await session.rewindFiles!('user-1', true), { canRewind: true, filesChanged: ['C:\\p\\hello.txt'], insertions: 1, deletions: 2 })
  assert.deepEqual(await session.rewindFiles!('user-1', false), { canRewind: true, skippedLinks: 0 })
  const sent = child.sent.filter(m => m.request?.subtype === 'rewind_files').map(m => m.request)
  assert.deepEqual(sent, [{ subtype: 'rewind_files', user_message_id: 'user-1', dry_run: true }, { subtype: 'rewind_files', user_message_id: 'user-1', dry_run: false }])
  child.kill()
})

test('분기 지점은 그 사용자 메시지 바로 앞의 메인 대화 기록(첫 메시지면 없음, 못 찾으면 null)', () => {
  const records = [
    { type: 'user', uuid: 'u1' }, { type: 'assistant', uuid: 'a1' }, { type: 'assistant', uuid: 'sub', parent_tool_use_id: 't' },
    { type: 'user', uuid: 'r1' }, { type: 'assistant', uuid: 'syn', isSynthetic: true }, { type: 'user', uuid: 'u2' }
  ]
  assert.equal(forkPoint(records, 'u2'), 'r1')
  assert.equal(forkPoint(records, 'u1'), undefined)
  assert.equal(forkPoint(records, 'nope'), null)
})

test('없는 공식 기능만 숨김 대상으로 본다', () => {
  assert.equal(rewindUnsupported(new Error('Unsupported control request: rewind_files')), true)
  assert.equal(rewindUnsupported(Object.assign(new Error('공식 forkSession을 지원하지 않습니다.'), { code: 'UNSUPPORTED_METHOD' })), true)
  assert.equal(rewindUnsupported(new Error('No file checkpoint found for this message')), false)
})

test('화면: 되돌리기는 Claude 리드의 사용자 메시지에만, 미리 보기 요약·버튼·입력창 다시 넣기', () => {
  assert.equal(canRewind(msg({}), 'claude', false, 'current'), true)
  assert.equal(canRewind(msg({ provider: 'codex' }), 'codex', false, 'current'), false)
  assert.equal(canRewind(msg({}), 'codex', false, 'current'), false)
  assert.equal(canRewind(msg({ role: 'lead' }), 'claude', false, 'current'), false)
  assert.equal(canRewind(msg({ role: 'worker' }), 'claude', false, 'current'), false)
  assert.equal(canRewind(msg({}), 'claude', true, 'current'), false)
  assert.equal(canRewind(msg({ sessionId: 'previous' }), 'claude', false, 'current'), false)
  assert.equal(canRewind(msg({ sessionId: undefined }), 'claude', false, 'current'), false)
  assert.deepEqual(rewindActions().map(a => a.mode), ['conversation', 'code', 'both'])
  const preview = { supported: true as const, canRewind: true, filesChanged: ['a.txt'], insertions: 3, deletions: 1 }
  assert.equal(rewindSummary(preview), '1줄이 지워지고 3줄이 추가됩니다 (파일 1개):')
  assert.equal(rewindReady(preview, false), true)
  assert.equal(rewindReady({ supported: true, canRewind: true, filesChanged: [] }, false), false)
  assert.equal(rewindReady({ supported: true, canRewind: true, filesChanged: [] }, true), true)
  assert.equal(rewindReady({ supported: true, canRewind: false, error: 'x' }, true), false)
  setPrefill('c2', '다시 보낼 글')
  assert.equal(takePrefill('c1'), '')
  assert.equal(takePrefill('c2'), '다시 보낼 글')
  assert.equal(takePrefill('c2'), '')
})

async function claudeConversation() {
  const f = fixture()
  const service = f.createService()
  const created = service.create(f.project.id, '대화', 'claude')
  service.send(created.id, 'make hello')
  await waitFor(() => Boolean(f.adapters.claude.sessions[0]?.sent.length))
  f.adapters.claude.sessions[0].emit({ t: 'done', text: 'made' })
  const id = service.currentId(created.id)
  await waitFor(() => !service.snapshot(id).active)
  service.send(id, 'edit hello')
  await waitFor(() => f.adapters.claude.sessions[0].sent.length === 2)
  f.adapters.claude.sessions[0].emit({ t: 'done', text: 'edited' })
  await waitFor(() => !service.snapshot(id).active)
  const users = service.snapshot(id).messages.filter(m => m.role === 'user')
  assert.ok(users.every(message => message.sessionId === service.snapshot(id).sessionId))
  const session = f.adapters.claude.sessions[0]
  const calls: { id: string; dryRun: boolean }[] = []
  const forks: string[] = []
  const base = sessionService(f.db)
  const tags: string[] = []
  setSessionService(f.db, { ...base, async forkBefore(_a, _s, _c, messageId) { forks.push(messageId); return messageId === users[0].id ? null : 'forked-session' }, async tagLead(_a, sessionId) { tags.push(sessionId) } })
  return { f, service, id, users, session, calls, forks, tags, setRewind(fn: (id: string, dryRun: boolean) => Promise<RewindFilesResult>) {
    (session as any).rewindFiles = async (messageId: string, dryRun: boolean) => { calls.push({ id: messageId, dryRun }); return fn(messageId, dryRun) }
  } }
}

test('code만: rewindFiles만 부르고 알림을 남기며 분기하지 않는다 / 미리 보기는 dryRun', async () => {
  const c = await claudeConversation()
  try {
    c.setRewind(async (_id, dryRun) => dryRun ? { canRewind: true, filesChanged: ['hello.txt'], insertions: 1, deletions: 1 } : { canRewind: true })
    assert.deepEqual(await c.service.rewindPreview(c.id, c.users[1].id), { supported: true, canRewind: true, filesChanged: ['hello.txt'], insertions: 1, deletions: 1 })
    const out = await c.service.rewind(c.id, c.users[1].id, 'code')
    assert.deepEqual(out, { codeRewound: true, conversation: null, prompt: null })
    assert.deepEqual(c.calls, [{ id: c.users[1].id, dryRun: true }, { id: c.users[1].id, dryRun: false }])
    assert.deepEqual(c.forks, [])
    assert.ok(c.service.snapshot(c.id).messages.some(m => m.role === 'system' && m.text === '코드를 되돌렸습니다.'))
  } finally { await c.f.cleanup() }
})

test('대화만: forkSession만 부르고 분기 대화와 그 메시지 글을 돌려준다(코드는 그대로)', async () => {
  const c = await claudeConversation()
  try {
    c.setRewind(async () => { throw new Error('should not be called') })
    const out = await c.service.rewind(c.id, c.users[1].id, 'conversation')
    assert.equal(out.codeRewound, false)
    assert.equal(out.conversation?.id, 'forked-session')
    assert.equal(out.prompt, 'edit hello')
    assert.deepEqual(c.calls, []); assert.deepEqual(c.forks, [c.users[1].id]); assert.deepEqual(c.tags, ['forked-session'])
    // 첫 메시지: 앞이 없으므로 새 대화(null)에 그 글
    const first = await c.service.rewind(c.id, c.users[0].id, 'conversation')
    assert.deepEqual(first, { codeRewound: false, conversation: null, prompt: 'make hello' })
  } finally { await c.f.cleanup() }
})

test('둘 다: 코드를 먼저 되돌리고 분기한다', async () => {
  const c = await claudeConversation()
  try {
    c.setRewind(async () => ({ canRewind: true }))
    const out = await c.service.rewind(c.id, c.users[1].id, 'both')
    assert.equal(out.codeRewound, true); assert.equal(out.conversation?.id, 'forked-session'); assert.equal(out.prompt, 'edit hello')
    assert.deepEqual(c.calls, [{ id: c.users[1].id, dryRun: false }]); assert.deepEqual(c.forks, [c.users[1].id])
  } finally { await c.f.cleanup() }
})

test('없는 공식 기능은 숨김(오류 없음), 그 밖의 오류는 보인다', async () => {
  const c = await claudeConversation()
  try {
    c.setRewind(async () => { throw new Error('Unsupported control request: rewind_files') })
    assert.deepEqual(await c.service.rewindPreview(c.id, c.users[1].id), { supported: false })
    assert.equal((await c.service.rewind(c.id, c.users[1].id, 'code')).unsupported, 'code')
    c.setRewind(async () => ({ canRewind: false, error: 'No file checkpoint found' }))
    await assert.rejects(c.service.rewind(c.id, c.users[1].id, 'code'), /코드를 되돌리지 못했습니다: No file checkpoint found/)
    c.setRewind(async () => { throw new Error('disk busy') })
    await assert.rejects(c.service.rewindPreview(c.id, c.users[1].id), /disk busy/)
    setSessionService(c.f.db, { ...sessionService(c.f.db), async forkBefore() { throw Object.assign(new Error('공식 forkSession을 지원하지 않습니다.'), { code: 'UNSUPPORTED_METHOD' }) } })
    assert.equal((await c.service.rewind(c.id, c.users[1].id, 'conversation')).unsupported, 'conversation')
    setSessionService(c.f.db, { ...sessionService(c.f.db), async forkBefore() { throw new Error('ENOSPC') } })
    await assert.rejects(c.service.rewind(c.id, c.users[1].id, 'conversation'), /대화를 되돌리지 못했습니다: ENOSPC/)
    // 화면: 숨김이 확인되면 그 선택지를 뺀다
    hideRewind('code')
    assert.deepEqual(rewindActions().map(a => a.mode), ['conversation'])
  } finally { await c.f.cleanup() }
})

test('Codex 대화에는 되돌리기를 만들지 않는다', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const created = service.create(f.project.id, '대화', 'codex')
    service.send(created.id, 'hi')
    await waitFor(() => Boolean(f.adapters.codex.sessions[0]?.sent.length))
    f.adapters.codex.sessions[0].emit({ t: 'done', text: 'ok' })
    const id = service.currentId(created.id)
    await waitFor(() => !service.snapshot(id).active)
    await assert.rejects(service.rewind(id, 'x', 'code'), /Claude 대화에서만/)
    await assert.rejects(service.rewindPreview(id, 'x'), /Claude 대화에서만/)
  } finally { await f.cleanup() }
})

test('되돌리는 동안 전송·중복 되돌리기를 막고 성공·실패 후 잠금을 푼다', async () => {
  const c = await claudeConversation()
  try {
    for (const fail of [false, true]) {
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      c.setRewind(async () => { await gate; if (fail) throw new Error('restore failed'); return { canRewind: true } })
      const pending = c.service.rewind(c.id, c.users[1].id, 'code')
      assert.equal(c.service.snapshot(c.id).switching, true)
      assert.throws(() => c.service.send(c.id, 'blocked'), /되돌리는 중/)
      await assert.rejects(c.service.rewind(c.id, c.users[1].id, 'code'), /되돌리는 중/)
      await assert.rejects(c.service.rewindPreview(c.id, c.users[1].id), /되돌리는 중/)
      release()
      if (fail) await assert.rejects(pending, /restore failed/)
      else await pending
      assert.equal(c.service.snapshot(c.id).switching, false)
    }
    c.setRewind(async () => ({ canRewind: true }))
    await c.service.rewind(c.id, c.users[1].id, 'code')
  } finally { await c.f.cleanup() }
})
