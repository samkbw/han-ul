import './helpers/i18n'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import type { AiEvent, OpenOptions } from '../src/main/adapters/types'
import { mapClaudeMessages } from '../src/main/transcript'
import { workerInput } from '../src/main/orchestra/notifier'

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode: string | null = null
  sent: any[] = []
  stdin = new Writable({ write: (chunk, _encoding, done) => {
    for (const line of String(chunk).trim().split('\n')) this.sent.push(JSON.parse(line))
    done()
  } })
  emitMessage(message: unknown): void { this.stdout.write(JSON.stringify(message) + '\n') }
  kill(): boolean {
    this.exitCode = 0; this.emit('exit', 0, null); this.stdout.end(); this.stderr.end(); this.emit('close', 0, null)
    return true
  }
  asChild(): ChildProcessWithoutNullStreams { return this as unknown as ChildProcessWithoutNullStreams }
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const collect = async (stream: AsyncIterable<AiEvent>) => { const out: AiEvent[] = []; for await (const e of stream) out.push(e); return out }
const options: OpenOptions = { acc: { id: 'account', provider: 'claude', name: '시험', home: 'C:\\사용자\\.claude' }, cwd: 'C:\\한글', role: 'worker', instructions: '' }
const result = workerInput({ kind: 'task_result', text: '결과 본문', task: { id: 't1', title: '제목', status: 'done' } } as any, 'codex')

test('워커 결과는 isSynthetic·client_composed로 보내고 origin은 넣지 않으며, 같은 uuid로 화면에 넘긴다', async () => {
  const child = new FakeChild()
  const session = await new ClaudeAdapter(() => child.asChild()).open(options)
  const events = collect(session.send(result, { synthetic: true }))
  await tick()
  const sent = child.sent.find(m => m.type === 'user')
  assert.equal(sent.isSynthetic, true)
  assert.equal(sent.client_composed, true)
  assert.equal('origin' in sent, false)
  child.emitMessage({ type: 'result', result: '' })
  assert.deepEqual((await events).filter(e => e.t === 'user'), [{ t: 'user', id: sent.uuid, text: result }])
  await session.close()
})

test('사용자가 보낸 입력은 지금처럼 일반 입력이고 CLI 되돌림만 사용자 메시지가 된다', async () => {
  const child = new FakeChild()
  const session = await new ClaudeAdapter(() => child.asChild()).open(options)
  const events = collect(session.send('질문'))
  await tick()
  const sent = child.sent.find(m => m.type === 'user')
  assert.equal('isSynthetic' in sent, false)
  assert.equal('client_composed' in sent, false)
  child.emitMessage({ type: 'user', uuid: sent.uuid, isReplay: true, parent_tool_use_id: null, message: { role: 'user', content: '질문' }, origin: { kind: 'human' } })
  child.emitMessage({ type: 'result', result: '' })
  assert.deepEqual((await events).filter(e => e.t === 'user'), [{ t: 'user', id: sent.uuid, text: '질문' }])
  await session.close()
})

test('기록의 isMeta(synthetic) 워커 결과는 사용자 말풍선이 아닌 워커 카드로, 다른 비사용자 입력은 숨김', () => {
  const messages = mapClaudeMessages([
    { type: 'user', uuid: 'u1', timestamp: '2026-12-03T00:00:00Z', message: { role: 'user', content: '질문' }, origin: { kind: 'human' } },
    { type: 'user', uuid: 's1', timestamp: '2026-12-03T00:00:01Z', isMeta: true, origin: { kind: 'unclassified' },
      message: { role: 'user', content: `[MESSAGE FROM NON-USER SOURCE - NOT USER INPUT]\n${result}` } },
    { type: 'user', uuid: 'n1', timestamp: '2026-12-03T00:00:02Z', isMeta: true, origin: { kind: 'task-notification' }, message: { role: 'user', content: '백그라운드 알림' } }
  ], 'account')
  assert.deepEqual(messages.map(m => [m.id, m.role, m.text]), [['u1', 'user', '질문'], ['s1:0', 'worker', '결과 본문']])
  // 화면에 바로 넘긴 카드(echo)와 기록을 다시 읽은 카드의 id가 같아 중복되지 않는다
  assert.equal(messages[1].taskId, 't1')
})
