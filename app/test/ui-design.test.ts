import './helpers/i18n'
// 화면 디자인 작업의 순수 로직 시험: 실행할 때 열 창, 생각 깊이 목록, 복제 진행 상태
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CLONE_IDLE, CLONE_MAX_LINES, cloneReducer, effortLabel, effortOptions, looksLikeGitUrl, OPEN_ON_LAUNCH_OPTIONS, type CloneState } from '../src/renderer/src/uiLogic'

test('실행할 때 열 창: 한울(권장)·한울 미니', () => {
  assert.deepEqual(OPEN_ON_LAUNCH_OPTIONS.map(o => o.value), ['main', 'mini'])
  assert.equal(OPEN_ON_LAUNCH_OPTIONS[0].label, '한울 (권장)')
})

test('생각 깊이: AI 기본값 따름이 항상 맨 앞 한 번', () => {
  assert.deepEqual(effortOptions(['low', 'default', 'high']).map(o => o.value), ['default', 'low', 'high'])
  assert.equal(effortOptions([])[0].label, 'default')
  assert.deepEqual(effortOptions(['default', 'default', 'low', 'low']).map(o => o.value), ['default', 'low'])
  assert.deepEqual(effortOptions(['low'], 'ultra').map(o => o.value), ['default', 'low', 'ultra'], '목록에 없는 지금 값도 보인다')
  assert.equal(effortLabel('high'), 'high')
  assert.equal(effortLabel('weird'), 'weird')
})

const run = (...actions: Parameters<typeof cloneReducer>[1][]): CloneState => actions.reduce(cloneReducer, CLONE_IDLE)

test('복제 진행: 줄 쌓기·퍼센트 갱신·끝·다른 복제 무시', () => {
  let s = run({ t: 'start', cloneId: 'a' }, { t: 'event', e: { cloneId: 'a', line: "Cloning into 'x'..." } },
    { t: 'event', e: { cloneId: 'a', line: 'Receiving objects:  10% (1/10)' } },
    { t: 'event', e: { cloneId: 'a', line: 'Receiving objects:  50% (5/10)' } },
    { t: 'event', e: { cloneId: 'b', line: '남의 줄' } })
  assert.deepEqual(s.lines, ["Cloning into 'x'...", 'Receiving objects:  50% (5/10)'])
  assert.equal(s.status, 'running')
  const project = { id: 'p', name: 'x', path: 'C:/x', createdAt: 0, lastOpenedAt: 0 }
  s = cloneReducer(s, { t: 'event', e: { cloneId: 'a', line: '', done: true, project } })
  assert.equal(s.status, 'done'); assert.equal(s.project, project)
  assert.equal(cloneReducer(s, { t: 'event', e: { cloneId: 'a', line: '늦은 줄' } }), s, '끝난 뒤 이벤트 무시')
})

test('복제 진행: 실패·취소·줄 수 제한', () => {
  const err = run({ t: 'start', cloneId: 'a' }, { t: 'event', e: { cloneId: 'a', line: 'fatal: x', error: '주소를 찾지 못했습니다' } })
  assert.equal(err.status, 'error'); assert.equal(err.error, '주소를 찾지 못했습니다')
  assert.equal(run({ t: 'start', cloneId: 'a' }, { t: 'cancel' }).status, 'cancelled')
  assert.equal(run({ t: 'cancel' }).status, 'idle')
  const many = run({ t: 'start', cloneId: 'a' }, ...Array.from({ length: CLONE_MAX_LINES + 5 }, (_, i) => ({ t: 'event' as const, e: { cloneId: 'a', line: `줄 ${i}` } })))
  assert.equal(many.lines.length, CLONE_MAX_LINES); assert.equal(many.lines.at(-1), `줄 ${CLONE_MAX_LINES + 4}`)
})

test('복제 주소 모양', () => {
  for (const ok of ['https://github.com/a/b.git', 'git@github.com:a/b.git', 'ssh://git@host/a.git']) assert.ok(looksLikeGitUrl(ok), ok)
  for (const bad of ['', 'github.com/a', 'https://a b', 'C:\\repo']) assert.ok(!looksLikeGitUrl(bad), bad)
})
