import './helpers/i18n'
// Codex 다음 턴 대기열: FIFO·상한·취소·멈춤·실패·첨부 복사
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FOLLOWUP_MAX, FollowupError, FollowupQueue, type Followup, type FollowupSnapshot } from '../src/main/conversation/followups'
import type { ImageInput } from '../src/main/attachments'

function harness(opts: { send?: (item: Followup) => Promise<void>; limit?: number } = {}) {
  const sent: string[] = []
  const snaps: FollowupSnapshot[] = []
  const queue = new FollowupQueue({
    conversationId: 'c1',
    limit: opts.limit,
    send: opts.send ?? (async item => { sent.push(item.text) }),
    onChange: s => snaps.push(s)
  })
  return { queue, sent, snaps, last: () => snaps[snaps.length - 1] }
}
const tick = () => new Promise(r => setImmediate(r))
const image = (name: string): ImageInput => ({ path: `C:/x/${name}.png`, mediaType: 'image/png', data: 'AAA' })

test('상한은 FOLLOWUP_MAX이고 넘으면 full, 빈 글은 empty', () => {
  const { queue } = harness({ send: () => new Promise(() => {}) })
  queue.turnStarted()
  for (let i = 0; i < FOLLOWUP_MAX; i++) queue.add(`글 ${i}`)
  assert.throws(() => queue.add('넘침'), (e: unknown) => e instanceof FollowupError && e.code === 'full')
  assert.throws(() => queue.add('   '), (e: unknown) => e instanceof FollowupError && e.code === 'empty')
  assert.equal(queue.snapshot().items.length, FOLLOWUP_MAX)
})

test('답하는 중 추가한 글은 턴이 끝난 뒤 추가 순서대로 한 개씩 보낸다', async () => {
  const { queue, sent } = harness()
  queue.turnStarted()
  queue.add('첫째'); queue.add('둘째')
  assert.deepEqual(sent, [])
  queue.turnEnded('done'); await tick()
  assert.deepEqual(sent, ['첫째'])
  queue.turnStarted(); queue.turnEnded('done'); await tick()
  assert.deepEqual(sent, ['첫째', '둘째'])
  queue.turnStarted(); queue.turnEnded('done'); await tick()
  assert.deepEqual(sent, ['첫째', '둘째'])
})

test('답하는 중이 아니면 추가한 글은 바로 보낸다', async () => {
  const { queue, sent } = harness()
  queue.add('바로')
  await tick()
  assert.deepEqual(sent, ['바로'])
})

test('보내는 중인 글은 취소할 수 없고, 대기 글만 취소된다', async () => {
  let release!: () => void
  const sent: string[] = []
  const { queue, last } = harness({ send: item => new Promise<void>(r => { sent.push(item.text); release = r }) })
  queue.turnStarted()
  const a = queue.add('a'); const b = queue.add('b')
  queue.turnEnded('done')
  assert.equal(last().items[0].status, 'sending')
  assert.equal(queue.cancel(a.id), false)
  assert.equal(queue.cancel(b.id), true)
  release(); await tick()
  assert.deepEqual(sent, ['a'])
  // turn/start가 받은 글은 대기 목록에서 빠지고 채팅의 공식 메시지로만 보인다
  assert.deepEqual(last().items.map(i => i.id), [])
  assert.equal(queue.cancel('없음'), false)
})

test('답이 취소로 끝나면 대기 글을 멈추고 이어서 보내기로 재개한다', async () => {
  const { queue, sent, last } = harness()
  queue.turnStarted()
  queue.add('남은 글')
  queue.turnEnded('cancelled'); await tick()
  assert.deepEqual(sent, [])
  assert.equal(last().paused, true)
  assert.equal(last().items.length, 1)
  queue.resume(); await tick()
  assert.deepEqual(sent, ['남은 글'])
  assert.equal(last().paused, false)
})

test('답이 오류로 끝나면 멈추고 오류 문구를 남긴다', async () => {
  const { queue, sent, last } = harness()
  queue.turnStarted()
  queue.add('글')
  queue.turnEnded('error'); await tick()
  assert.deepEqual(sent, [])
  assert.equal(last().paused, true)
  assert.ok(last().error)
})

test('turn/start 실패 시 글을 맨 앞에 되돌리고 멈추며 중복 전송하지 않는다', async () => {
  let fail = true
  const { queue, sent, last } = harness({ send: async item => { if (fail) throw new Error('boom'); sent.push(item.text) } })
  queue.turnStarted()
  queue.add('x'); queue.add('y')
  queue.turnEnded('done'); await tick()
  assert.equal(last().paused, true)
  assert.deepEqual(last().items.map(i => i.text), ['x', 'y'])
  assert.match(last().error ?? '', /boom/)
  fail = false
  queue.resume(); await tick()
  assert.deepEqual(sent, ['x'])
  assert.deepEqual(last().items.map(i => [i.text, i.status]), [['y', 'pending']])
  assert.equal(last().paused, false)
})

test('turn/start 응답 전에 턴 종료 알림이 오면 응답 뒤에 처리한다', async () => {
  let release!: () => void
  const { queue, sent } = harness({ send: item => new Promise<void>(r => { release = () => { sent.push(item.text); r() } }) })
  queue.turnStarted()
  queue.add('p'); queue.add('q')
  queue.turnEnded('done')
  queue.turnEnded('done')
  await tick()
  assert.deepEqual(sent, [])
  release(); await tick(); await tick()
  // p 응답 뒤 미뤄 둔 'done'을 적용해 q가 바로 나가고, q는 아직 응답 대기 중이다
  assert.deepEqual(sent, ['p'])
  assert.equal(queue.snapshot().items[0].text, 'q')
  assert.equal(queue.snapshot().items[0].status, 'sending')
})

test('첨부는 추가 시점의 복사본을 쓰고, 목록에는 개수만 보인다', async () => {
  const sentImages: number[] = []
  const { queue, last } = harness({ send: async item => { sentImages.push(item.images.length) } })
  queue.turnStarted()
  const images = [image('a')]
  queue.add('그림', images)
  images.push(image('b'))
  assert.equal(last().items[0].images, 1)
  assert.equal(typeof last().items[0].images, 'number')
  queue.turnEnded('done'); await tick()
  assert.deepEqual(sentImages, [1])
})

test('clear는 대기 글만 비우고 보내는 중인 글은 둔다', async () => {
  const { queue, last } = harness({ send: () => new Promise(() => {}) })
  queue.turnStarted()
  queue.add('a'); queue.add('b')
  queue.turnEnded('done')
  queue.clear()
  assert.deepEqual(last().items.map(i => i.status), ['sending'])
})

test('빈 목록이면 onChange를 다시 부르지 않는다', () => {
  const { queue, snaps } = harness()
  const before = snaps.length
  queue.clear()
  assert.equal(snaps.length, before)
})

test('unsent and edited inputs merge before the current draft without duplicate files or pasted images', async () => {
  const { restoreInputText, restoreInputAttachments } = await import('../src/shared/ipc-types')
  assert.equal(restoreInputText('old', 'new'), 'old\nnew')
  assert.equal(restoreInputText('old', ' old '), 'old')
  assert.equal(restoreInputText('old', '  '), 'old')
  const file = { path: 'file', name: 'file', kind: 'file' as const, size: 1 }
  const photo = { ...file, kind: 'image' as const, path: '', dataUrl: 'one' }
  const other = { ...photo, dataUrl: 'two' }
  assert.deepEqual(restoreInputAttachments([file, photo], [other, file, photo]), [file, photo, other])
})

test('Claude send-now label is only on the last supported item', async () => {
  const { claudeSendNowLabel } = await import('../src/shared/ipc-types')
  assert.equal(claudeSendNowLabel(1, true), undefined)
  assert.equal(claudeSendNowLabel(2, false, 'ready'), undefined)
  assert.equal(claudeSendNowLabel(1, true, 'ready'), '지금 보내기')
  assert.equal(claudeSendNowLabel(2, true, 'blocked'), '모두 지금 보내기')
})
