import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { requestClose } from '../src/renderer/src/closeConfirm'
import { answerConfirm, subscribeConfirm, type ConfirmRequest } from '../src/renderer/src/confirm'

test('입력하지 않은 창은 묻지 않고 닫는다', async () => {
  const pending = { current: false }
  let closed = 0
  await requestClose(pending, false, () => { closed++ })
  assert.equal(closed, 1)
  assert.equal(pending.current, false)
})

test('입력한 창은 공용 확인 창에서 계속 작성 또는 닫기를 선택하고 중복 요청을 막는다', async () => {
  const pending = { current: false }
  let closed = 0
  const requests: ConfirmRequest[] = []
  const off = subscribeConfirm(request => { if (request) requests.push(request) })
  const close = () => { closed++ }
  try {
    const first = requestClose(pending, true, close)
    await requestClose(pending, true, close)
    assert.equal(requests.length, 1)
    const request = requests[0]
    assert.equal(request.title, '저장하지 않은 변경 내용')
    assert.equal(request.message, '변경 내용을 저장하지 않고 닫을까요?')
    assert.equal(request.confirmLabel, '닫기')
    assert.equal(request.cancelLabel, '계속 작성')
    assert.equal(request.defaultFocus, 'cancel')
    answerConfirm(request.id, false)
    await first
    assert.equal(closed, 0)
    assert.equal(pending.current, false)

    const second = requestClose(pending, true, close)
    assert.equal(requests.length, 2)
    answerConfirm(requests[1].id, true)
    await second
    assert.equal(closed, 1)
    assert.equal(pending.current, false)
  } finally {
    off()
  }
})
