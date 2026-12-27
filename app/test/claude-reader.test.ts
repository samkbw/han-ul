import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handle, type Request } from '../src/main/sessions/claude-reader'

const run = (request: Request, sdk: Record<string, unknown>) =>
  new Promise<{ data?: unknown; error?: string }>(ok => { void handle(request, ok, async () => sdk as any) })

test('claude reader calls the official SDK functions with the request dir', async () => {
  const calls: unknown[][] = []
  const sdk = {
    listSessions: async (o: any) => { calls.push(['list', o]); return [] },
    getSessionInfo: async (id: string, o: any) => ({ id, dir: o.dir }),
    tagSession: async (...a: unknown[]) => { calls.push(['tag', ...a]) },
    archiveSession: async (...a: unknown[]) => { calls.push(['archive', ...a]) },
    unarchiveSession: async (...a: unknown[]) => { calls.push(['unarchive', ...a]) },
    renameSession: async (...a: unknown[]) => { calls.push(['rename', ...a]) },
    getSessionMessages: async () => []
  }
  assert.equal((await run({ action: 'list', cwd: 'C:/p' }, sdk)).error, undefined)
  assert.deepEqual(calls.filter(c => c[0] === 'list').map(c => (c[1] as any).includeProgrammatic).sort(), [false, true])
  assert.deepEqual((await run({ action: 'info', cwd: 'C:/p', sessionId: 's' }, sdk)).data, { id: 's', dir: 'C:/p' })
  assert.deepEqual(await run({ action: 'tag', cwd: 'C:/p', sessionId: 's', tag: 'hanul' }, sdk), { data: [] })
  assert.deepEqual(calls.find(c => c[0] === 'tag'), ['tag', 's', 'hanul', { dir: 'C:/p' }])
  assert.deepEqual(await run({ action: 'archive', cwd: 'C:/p', sessionId: 's' }, sdk), { data: [] })
  assert.deepEqual(await run({ action: 'unarchive', cwd: 'C:/p', sessionId: 's' }, sdk), { data: [] })
  assert.deepEqual(calls.find(c => c[0] === 'unarchive'), ['unarchive', 's', { dir: 'C:/p' }])
  await run({ action: 'rename', cwd: 'C:/p', sessionId: 's', title: 't' }, sdk)
  assert.deepEqual(calls.find(c => c[0] === 'rename'), ['rename', 's', 't', { dir: 'C:/p' }])
  assert.equal((await run({ action: 'read', cwd: 'C:/p', sessionId: 's' }, sdk)).error, undefined)
})

test('claude reader replies with an error for missing official functions and SDK failures', async () => {
  assert.match((await run({ action: 'tag', cwd: 'C:/p', sessionId: 's' }, {})).error!, /tagSession/)
  assert.match((await run({ action: 'list', cwd: 'C:/p' }, {})).error!, /공식 세션 목록/)
  assert.match((await run({ action: 'info', cwd: 'C:/p', sessionId: 's' }, { getSessionInfo: async () => { throw new Error('boom') } })).error!, /boom/)
  assert.match((await run({ action: 'fork', cwd: 'C:/p', sessionId: 's', messageId: 'm' }, { getSessionMessages: async () => [] })).error!, /forkSession/)
})
