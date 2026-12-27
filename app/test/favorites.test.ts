import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { leadTools, workerTools } from '../src/main/bridge'
import { FavoriteProposals } from '../src/main/favorites/proposals'
import { FavoritesRepository } from '../src/main/favorites/repository'
import { localTime } from '../src/main/schedule/occurrences'
import { reminderPlan } from '../src/main/schedule/reminders'
import { ScheduleRepository } from '../src/main/schedule/repository'
import { openDb } from '../src/main/store/db'
import { checkFavoriteDraft, favoriteAction, type FavoriteForm } from '../src/shared/favorites'

test('형태별 실행 동작과 공식 스킬 이름을 구별한다', () => {
  const cases: [FavoriteForm, string, string][] = [
    ['method', '성공 순서를 실행해 줘', 'input'], ['app', 'addon-id', 'app'],
    ['link', 'https://example.com', 'link'], ['file', 'C:\\문서\\결과.txt', 'file']
  ]
  for (const [form, content, type] of cases) {
    const draft = checkFavoriteDraft({ title: '  예제  ', form, content })
    assert.equal(draft.title, '예제')
    assert.deepEqual(favoriteAction(draft), { type, content, skill: false })
  }
  const skill = checkFavoriteDraft({ title: '스킬', form: 'method', content: 'my-plugin:summary', skill: true })
  assert.deepEqual(favoriteAction(skill), { type: 'input', content: 'my-plugin:summary', skill: true })
})

test('잘못된 초안과 링크·파일·스킬 형식을 거부한다', () => {
  const base = { title: '예제', form: 'app', content: 'addon-id' }
  for (const patch of [
    { title: ' ' }, { title: '가'.repeat(201) }, { form: 'toString' }, { form: 'memo' }, { content: '' },
    { form: 'link', content: 'file:///C:/something.txt' }, { form: 'link', content: 'https://' },
    { form: 'file', content: '../relative.txt' }, { skill: true },
    { form: 'method', content: '$summary', skill: true }, { form: 'method', content: '두 단어', skill: true }
  ]) assert.throws(() => checkFavoriteDraft({ ...base, ...patch }))
})

test('확인한 초안만 순서대로 저장하고 일정과 독립적으로 관리한다', () => {
  const db = openDb(':memory:')
  try {
    const repo = new FavoritesRepository(db)
    const proposals = new FavoriteProposals(repo, id => id === 'old' ? 'new' : id)
    const schedules = new ScheduleRepository(db)
    for (const title of ['취소할 초안', '등록할 초안', '다음 초안']) proposals.propose('old', { title, form: 'method', content: '내용' })
    const [cancel, save, next] = proposals.list('new')
    assert.deepEqual(proposals.list('other'), [])
    assert.deepEqual(repo.list(), [])
    assert.throws(() => proposals.decide('other', save.id, true))
    proposals.decide('new', cancel.id, false)
    proposals.decide('new', save.id, true)
    proposals.decide('new', next.id, true)
    assert.throws(() => proposals.decide('new', save.id, true))
    const [first, second] = repo.list()
    assert.equal(first.conversationId, 'new')
    assert.ok(first.position < second.position)
    repo.rename(first.id, '새 이름')
    assert.equal(repo.list()[0].title, '새 이름')

    const date = '2026-12-08'
    const start = localTime(date, '12:00')
    const meeting = schedules.add({ title: '회의', date, time: '14:00' }, start)
    const plan = reminderPlan(schedules.schedules(), start, localTime(date, '13:00'), () => undefined)
    assert.ok(!('favoriteId' in plan.due[0].items[0]))
    repo.remove(first.id)
    assert.equal(schedules.schedules()[0].id, meeting.id)
    assert.ok(!('favoriteId' in schedules.schedules()[0]))
    assert.deepEqual(repo.list().map(item => item.id), [second.id])
  } finally { db.close() }
})

test('기존 메모는 원본 그대로 읽고 실행은 거부한다', () => {
  const db = openDb(':memory:')
  try {
    db.prepare(`INSERT INTO favorites(id,title,form,content,skill,conversation_id,created_at,position)
      VALUES ('legacy', '기존 메모', 'memo', '원래 내용', 0, 'conversation', 0, 1)`).run()
    const repo = new FavoritesRepository(db)
    const [item] = repo.list()
    assert.deepEqual(item, {
      id: 'legacy', title: '기존 메모', form: 'memo', content: '원래 내용',
      skill: false, conversationId: 'conversation', createdAt: 0, position: 1
    })
    assert.throws(() => favoriteAction(item), /지원이 종료된 즐겨찾기 형태/)
    assert.deepEqual(repo.list(), [item])
  } finally { db.close() }
})

test('즐겨찾기 도구는 리드에게만 제공한다', () => {
  for (const name of ['propose_favorite', 'list_favorites']) {
    assert.ok(leadTools.some(tool => tool.name === name))
    assert.ok(!workerTools.some(tool => tool.name === name))
  }
  const properties = leadTools.find(tool => tool.name === 'propose_favorite')?.inputSchema.properties as Record<string, unknown>
  assert.deepEqual(properties.form, { type: 'string', enum: ['method', 'app', 'link', 'file'] })
})
