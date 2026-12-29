import './helpers/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readSession, setSessionService } from '../src/main/transcript/sessions'
import type { SessionService } from '../src/main/sessions'
import type { DB } from '../src/main/store/db'
import { fixture, waitFor } from './fakes'

const account = { id: 'a', provider: 'codex' as const, name: 'Codex', home: tmpdir() }
const fakeDb = () => ({ prepare: () => ({ all: () => [] }) }) as unknown as DB

function service(counts: { list: number; read: number }, readDelay = 20): SessionService {
  return {
    async listSessions() { counts.list++; return new Promise(() => undefined) }, // 전체 목록은 끝나지 않는다고 가정
    async readMessages(_a, sessionId) {
      counts.read++
      await new Promise(r => setTimeout(r, readDelay))
      return [{ id: `${sessionId}:1`, role: 'user', text: 'hi', createdAt: 1 } as any]
    }
  }
}

test('공식 경로가 있으면 전체 목록을 기다리지 않고, 동시 읽기는 하나로 합치고, 바뀌지 않으면 재사용', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-read-cache-'))
  try {
    const file = path.join(dir, 'rollout.jsonl')
    writeFileSync(file, 'a')
    const db = fakeDb(), counts = { list: 0, read: 0 }
    setSessionService(db, service(counts))
    const [a, b] = await Promise.all([readSession(db, account, 's1', dir, false, file), readSession(db, account, 's1', dir, false, file)])
    assert.equal(a, b)
    assert.deepEqual(counts, { list: 0, read: 1 })
    await readSession(db, account, 's1', dir, false, file)
    assert.equal(counts.read, 1, '파일이 그대로면 다시 읽지 않는다')
    writeFileSync(file, 'ab'); utimesSync(file, new Date(), new Date(Date.now() + 5000))
    await readSession(db, account, 's1', dir, false, file)
    assert.equal(counts.read, 2, '파일이 바뀌면 다시 읽는다')
    await readSession(db, account, 's1', dir, true, file)
    assert.equal(counts.read, 3, 'force면 다시 읽는다')
    await readSession(db, account, 's1', dir, false, file)
    assert.equal(counts.read, 3, 'force로 읽은 뒤에도 파일 기준으로 재사용')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('Codex force 읽기는 읽기 전 공식 메타를 붙여, 다음 목록 값이 같으면 다시 읽지 않고 다르면 다시 읽는다', async () => {
  const db = fakeDb(), counts = { list: 0, read: 0 }
  let meta = 'm1'
  setSessionService(db, {
    async listSessions() { counts.list++; return [{ id: 's2', title: 's2', lastModified: meta as any }] },
    async findSession() { return { id: 's2', title: 's2', lastModified: meta as any } },
    async readMessages(_a, sessionId) { counts.read++; return [{ id: `${sessionId}:1`, role: 'user', text: 'hi', createdAt: 1 } as any] }
  })
  await readSession(db, account, 's2', tmpdir(), true)
  assert.equal(counts.read, 1)
  await readSession(db, account, 's2', tmpdir(), false)
  assert.equal(counts.read, 1, '턴 완료 force 읽기 뒤 같은 변경의 목록 알림은 다시 읽지 않는다')
  meta = 'm2'
  await readSession(db, account, 's2', tmpdir(), false)
  assert.equal(counts.read, 2, '실제 새 변경은 다시 읽는다')
})

test('fresh 목록은 진행 중인 공식 읽기를 공유하고, 완료 후 새 요청은 다시 읽는다', async () => {
  const { OfficialSessions } = await import('../src/main/sessions')
  let loads = 0, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const codex = { async listSessions() { loads++; if (loads === 1) await gate; return [] } }
  const service = new OfficialSessions(codex as any)
  const first = service.listSessions(account, 'c', { fresh: true })
  assert.equal(service.listSessions(account, 'c', { fresh: true }), first, '같은 동기 묶음의 fresh는 합친다')
  await Promise.resolve()
  const [a, b] = [service.listSessions(account, 'c', { fresh: true }), service.listSessions(account, 'c', { fresh: true })]
  release()
  await Promise.all([first, a, b])
  assert.equal(a, b)
  assert.equal(loads, 1)
  await service.listSessions(account, 'c', { fresh: true })
  assert.equal(loads, 2)
})

test('진행 중인 대화 기록을 읽을 때 변경 신호가 겹치면 후속 기록 읽기는 한 번만 실행한다', async () => {
  const f = fixture()
  try {
    f.adapters.claude.records.set('selected', [])
    const service = f.createService()
    service.create(f.project.id, 'lead', 'claude')
    await service.list(f.project.id)
    let reads = 0
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    setSessionService(f.db, {
      async listSessions() { return [] },
      async readMessages() {
        if (++reads === 1) await gate
        return []
      }
    })
    const id = 'selected'
    const first = service.refreshHistory(id, id)
    await waitFor(() => reads === 1)
    const changes = [service.refreshHistory(id, undefined, true), service.refreshHistory(id, id), service.refreshHistory(id, id)]
    const view = service.refreshForView(id)
    release()
    await Promise.all([first, view, ...changes])
    assert.equal(reads, 2)
  } finally { await f.cleanup() }
})

test('인계 뒤 압축된 Codex 기록은 단건 조회 없이 파일 변경을 확인한다', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-zst-'))
  try {
    const file = path.join(dir, 'rollout.jsonl')
    const db = fakeDb(), counts = { list: 0, read: 0 }
    setSessionService(db, { ...service(counts, 0), async findSession() { counts.list++; return null } })
    const read = () => readSession(db, account, 'old', dir, false, file)
    writeFileSync(file + '.zst', 'a')
    await read()
    await read()
    assert.deepEqual(counts, { list: 0, read: 1 })
    writeFileSync(file, 'plain')
    await read()
    assert.equal(counts.read, 2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
