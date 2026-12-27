import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { fixture } from './fakes'
import { defaultAccount } from '../src/main/conversation'
import { lastConversation, saveLastConversation } from '../src/main/store/workspace'
import { setSessionService } from '../src/main/transcript/sessions'
import { OfficialSessions, type SessionService } from '../src/main/sessions'
import { CodexAdapter } from '../src/main/adapters/codex'
import type { SpawnCli } from '../src/main/adapters/process'

// Exercise the registered handler without starting Electron or its background services.
function restore(f: ReturnType<typeof fixture>, conversations: object): Promise<unknown> {
  const source = readFileSync(path.join(__dirname, '../src/main/ipc.ts'), 'utf8')
  const body = source.slice(source.indexOf("'conversations.last': async"), source.indexOf("'conversations.setLast':"))
  const js = `const handler = { ${body} };`
  const handlers = new Function('db', 'conversations', 'lastConversation', 'saveLastConversation', 'log', 'errMsg', `${js}; return handler;`)(
    f.db, conversations, lastConversation, saveLastConversation, { info() {}, warn() {} }, String)
  return handlers['conversations.last'](f.project.id)
}

test('opening a listed conversation saves and shows its own ID', () => {
  const source = readFileSync(path.join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
  const pick = source.slice(source.indexOf('const pick = useCallback'), source.indexOf('// 모드에 들어갈 때'))
  assert.match(pick, /await api\.invoke\('conversations\.setLast', projectId, c\?\.id \?\? null\)[\s\S]*?setConversation\(c\)/)
  assert.doesNotMatch(pick, /rekeyed|event\.to/)
})

test('Claude last conversation opens while the Codex full list remains pending and matches list mapping', async () => {
  const f = fixture(), service = f.createService()
  let release!: (value: []) => void
  let codexFinished = false
  const raw = { sessionId: 'last', customTitle: 'official title', lastModified: 12, createdAt: 3, tag: 'hanul' }
  const codex = new CodexAdapter()
  codex.listSessions = () => new Promise(resolve => { release = resolve }).then(value => { codexFinished = true; return value as [] })
  const sessions = new OfficialSessions(codex, async (_account, request) => request.action === 'info' ? raw : [raw])
  const account = defaultAccount(f.db, 'claude')
  defaultAccount(f.db, 'codex')
  setSessionService(f.db, sessions)
  saveLastConversation(f.db, f.project.id, { id: raw.sessionId, accountId: account.id, provider: 'claude' })
  const listing = service.list(f.project.id)
  try {
    const found = await restore(f, service)
    assert.equal(codexFinished, false)
    assert.equal(service.leadAccount('last')?.id, account.id)
    release([])
    assert.deepEqual(found, (await listing).find(c => c.id === 'last'))
  } finally { release([]); await listing; await f.cleanup() }
})

test('Codex last lookup sends includedThreadIds and missing or archived sessions clear the saved conversation', async () => {
  const f = fixture(), service = f.createService(), requests: any[] = []
  let available = true
  const spawn: SpawnCli = () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, signalCode: null })
    Object.assign(child, {
      kill() { child.exitCode = 0; child.emit('exit', 0); return true },
      stdin: new Writable({ write(chunk, _encoding, done) {
        const request = JSON.parse(String(chunk)); requests.push(request)
        if (request.id) queueMicrotask(() => child.stdout.write(JSON.stringify({ id: request.id, result: request.method === 'thread/list'
          ? { data: available ? [{ id: 'last', name: 'title', source: 'cli', updatedAt: 12 }] : [] } : {} }) + '\n'))
        done()
      } })
    })
    return child as unknown as ReturnType<SpawnCli>
  }
  const account = defaultAccount(f.db, 'codex')
  setSessionService(f.db, new OfficialSessions(new CodexAdapter(spawn)))
  const save = () => saveLastConversation(f.db, f.project.id, { id: 'last', accountId: account.id, provider: 'codex' })
  try {
    save()
    assert.equal((await restore(f, service) as { id: string }).id, 'last')
    assert.deepEqual(requests.find(r => r.method === 'thread/list').params, {
      cwd: f.cwd, sourceKinds: ['cli', 'exec', 'appServer', 'vscode'], includedThreadIds: ['last']
    })
    available = false
    for (const reason of ['archived', 'missing']) {
      save()
      assert.equal(await restore(f, service), null, reason)
      assert.equal(lastConversation(f.db, f.project.id), null, reason)
    }
  } finally { await f.cleanup() }
})

for (const mode of ['absent', 'throw'] as const) test(`session lookup ${mode} falls back to the full list`, async () => {
  const f = fixture(), service = f.createService()
  const account = defaultAccount(f.db, 'claude')
  let lists = 0
  const sessions: SessionService = {
    async listSessions() { lists++; return [{ id: 'last', title: 'listed', lastModified: 1 }] },
    async readMessages() { return [] }
  }
  if (mode === 'throw') sessions.findSession = async () => { throw new Error('lookup unavailable') }
  setSessionService(f.db, sessions)
  saveLastConversation(f.db, f.project.id, { id: 'last', accountId: account.id, provider: 'claude' })
  try {
    assert.equal((await restore(f, service) as { id: string }).id, 'last')
    assert.ok(lists > 0)
  } finally { await f.cleanup() }
})

for (const mode of ['absent', 'throw'] as const) test(`conversation lookup ${mode} falls back in IPC`, async () => {
  const f = fixture()
  let lists = 0
  const conversations = {
    async list() { lists++; return [{ id: 'last' }] },
    ...(mode === 'throw' ? { async findConversation() { throw new Error('lookup unavailable') } } : {})
  }
  saveLastConversation(f.db, f.project.id, { id: 'last', accountId: null, provider: null })
  try {
    assert.deepEqual(await restore(f, conversations), { id: 'last' })
    assert.equal(lists, 1)
  } finally { await f.cleanup() }
})
