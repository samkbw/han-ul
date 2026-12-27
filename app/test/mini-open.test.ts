import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fixture, waitFor } from './fakes'
import { defaultAccount } from '../src/main/conversation'
import { setSessionService } from '../src/main/transcript/sessions'
import type { SessionInfo } from '../src/main/sessions'

test('미니 방은 계정별로 공식 세션을 확인하고 Codex 전체 목록을 조회하지 않는다', async () => {
  const f = fixture(), service = f.createService()
  const claude = defaultAccount(f.db, 'claude'), codex = defaultAccount(f.db, 'codex')
  let release!: (value: SessionInfo | null) => void
  let complete = false
  const requested: string[] = []
  setSessionService(f.db, {
    async listSessions(account) {
      assert.equal(account.id, claude.id)
      return [{ id: 'claude-room', title: '공식 제목', lastModified: 10 }, { id: 'archived-room', title: '보관됨', lastModified: 1, archived: true }]
    },
    async findSession(account, _cwd, id) {
      assert.equal(account.id, codex.id)
      requested.push(id)
      return id === 'codex-room' ? new Promise(resolve => { release = resolve }) : null
    },
    async readMessages() { return [] }
  })
  const ids = ['claude-room', 'codex-room', 'archived-room', 'removed-room']
  const later = service.messengerConversations(f.project.id, codex.id, ids).then(value => { complete = true; return value })
  try {
    const first = await service.messengerConversations(f.project.id, claude.id, ids)
    assert.equal(complete, false)
    assert.deepEqual(first.map(c => [c.id, c.title, !!c.archived]), [['claude-room', '공식 제목', false], ['archived-room', '보관됨', true]])
    release({ id: 'codex-room', title: 'Codex 공식 제목', lastModified: 20 })
    assert.deepEqual((await later).map(c => c.id), ['codex-room'])
    assert.deepEqual(requested, ids)
  } finally { release?.(null); await later; await f.cleanup() }
})

test('미확인 방을 열 때 다른 AI의 조회가 끝날 때까지 기다리지 않는다', async () => {
  const f = fixture(), service = f.createService()
  defaultAccount(f.db, 'claude'); defaultAccount(f.db, 'codex')
  let release!: (value: null) => void
  setSessionService(f.db, {
    async listSessions() { throw new Error('전체 목록을 읽으면 안 됩니다.') },
    async findSession(account, _cwd, id) {
      assert.equal(id, 'selected')
      return account.provider === 'claude' ? { id, title: '선택한 방', lastModified: 1 } : new Promise(resolve => { release = resolve })
    },
    async readMessages() { return [] }
  })
  try {
    assert.equal((await service.findMessengerConversation(f.project.id, 'selected'))?.title, '선택한 방')
  } finally { release?.(null); await f.cleanup() }
})

test('미니 리드 미리 준비는 고급 모드와 독립적이고 보내기 전 입력을 호출하지 않는다', async () => {
  const f = fixture(), service = f.createService()
  try {
    const advanced = service.prestart(f.project.id, 'claude')
    const mini = service.prestart(f.project.id, 'codex', 'default', undefined, 'mini:1')
    await waitFor(() => f.notifications.some(n => n.id === mini.draftId && n.event.t === 'ready'))
    assert.equal(service.prestartInfo()?.draftId, advanced.draftId)
    assert.equal(service.prestart(f.project.id, 'codex', 'default', undefined, 'mini:1').draftId, mini.draftId)
    assert.equal(f.adapters.codex.sessions[0].sent.length, 0)
    const conversation = service.create(f.project.id, '새 대화', 'codex', 'default', mini.draftId)
    assert.equal(conversation.id, mini.draftId)
    assert.equal(service.prestartInfo()?.draftId, advanced.draftId)
    assert.equal(f.adapters.codex.opens.length, 1)
    await service.stopPrestartScope('mini:1')
    assert.equal(f.adapters.codex.sessions[0].closeCount, 0)
  } finally { await f.cleanup() }
})

test('미리 준비가 실패하면 같은 미니 창에서 새로 준비할 수 있다', async () => {
  const f = fixture(), service = f.createService()
  let reject!: (error: Error) => void
  f.adapters.codex.opening = new Promise((_, fail) => { reject = fail })
  try {
    const first = service.prestart(f.project.id, 'codex', 'default', undefined, 'mini:1')
    await waitFor(() => f.adapters.codex.opens.length === 1)
    reject(new Error('연결 실패'))
    await waitFor(() => f.notifications.some(n => n.id === first.draftId && n.event.t === 'ready' && !n.event.ok))
    f.adapters.codex.opening = undefined
    const second = service.prestart(f.project.id, 'codex', 'default', undefined, 'mini:1')
    assert.notEqual(second.draftId, first.draftId)
    await waitFor(() => f.notifications.some(n => n.id === second.draftId && n.event.t === 'ready' && n.event.ok))
  } finally { await f.cleanup() }
})

test('미니 목록 화면은 공식 목록 및 리드 준비를 기다리지 않는다', () => {
  const read = (file: string) => readFileSync(path.join(__dirname, '../src/renderer/src', file), 'utf8')
  const app = read('App.tsx'), messenger = read('messenger/Messenger.tsx')
  assert.match(app, /void api\.invoke\('basic\.workspace'\)\.then\(w =>/)
  assert.match(app, /preparedFrame = requestAnimationFrame\(\(\) => \{\s*console\.info\(`\[화면\] 미니 화면 표시/)
  assert.match(app, /await api\.invoke\('messenger\.conversation', projectId, conversationId\)/)
  assert.doesNotMatch(messenger, /useConversations\(/)
  assert.match(messenger, /\{open\?\.map\(row\)\}/)
  assert.match(messenger, /textarea rows=\{2\}/)
})
