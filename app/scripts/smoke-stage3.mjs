// Real read-only authentication/usage checks and a tiny transcript-only lead handoff.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tsImport } from 'tsx/esm/api'
const { ClaudeAdapter } = await tsImport('../src/main/adapters/claude.ts', import.meta.url)
const { CodexAdapter } = await tsImport('../src/main/adapters/codex.ts', import.meta.url)
const { closeChildren } = await tsImport('../src/main/adapters/process.ts', import.meta.url)
const { Conversations } = await tsImport('../src/main/conversation/index.ts', import.meta.url)
const { SUMMARY_PROMPT } = await tsImport('../src/main/conversation/handoff.ts', import.meta.url)
const { PermissionQueue } = await tsImport('../src/main/permission/index.ts', import.meta.url)
const { openDb } = await tsImport('../src/main/store/db.ts', import.meta.url)
const { addProject } = await tsImport('../src/main/store/projects.ts', import.meta.url)
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const fixture = join(root, '.tmp-test', `stage3-smoke-${Date.now()}`)
mkdirSync(join(fixture, 'project'), { recursive: true })
const results = []
const report = (test, ok, detail) => { results.push({ test, ok, detail }); console.log(`SMOKE ${JSON.stringify(results.at(-1))}`) }
const adapters = { claude: new ClaudeAdapter(), codex: new CodexAdapter() }
const account = provider => ({ id: `default-${provider}`, provider, name: provider, home: join(homedir(), `.${provider}`) })
let service, db
try {
  if (process.argv[2] !== 'handoff') {
    const home = join(fixture, 'fake-claude'); mkdirSync(home)
    const status = await adapters.claude.loginStatus({ ...account('claude'), home })
    report('temporary Claude config is logged out', status === 'logged_out', status)
    for (const provider of ['codex', 'claude']) {
      try {
        const usage = await adapters[provider].readUsage(account(provider))
        report(`${provider} default usage`, usage.windows.length > 0, usage)
      } catch (e) { report(`${provider} default usage`, false, String(e)) }
    }
  }
  if (process.argv[2] !== 'usage') {
    // The real Claude answers the first turn. Only its summary is substituted, to prove the detail comes from the file.
    const open = adapters.claude.open.bind(adapters.claude)
    adapters.claude.open = async opts => {
      const session = await open(opts), send = session.send.bind(session)
      session.send = async function* (text, options) {
        if (text === SUMMARY_PROMPT) { yield { t: 'done', text: 'A short conversation. The detail is omitted.' }; return }
        yield* send(text, options)
      }
      return session
    }
    db = openDb(join(fixture, 'app.db'))
    const project = addProject(db, '시험', join(fixture, 'project'))
    const waiters = new Map()
    const permissions = new PermissionQueue(request => {
      if (request) {
        const readTranscript = request.kind === 'command' && /rg\s|Get-Content|type\s/i.test(request.detail)
          && request.detail.includes('transcripts') && request.detail.includes(fixture.split(/[\\/]/).at(-1))
          && !/Remove-Item|Set-Content|Out-File|\bdel\b|\brm\b|>/.test(request.detail)
        queueMicrotask(() => permissions.answer(request.id, readTranscript ? 'allow' : 'deny'))
      }
    })
    service = new Conversations(db, join(fixture, 'userData'), permissions, (id, event) => { if (event.t === 'idle') waiters.get(id)?.() }, adapters)
    const idle = id => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('turn timed out')), 240000)
      waiters.set(id, () => { clearTimeout(timer); waiters.delete(id); resolve() })
    })
    const ask = async (id, text) => { const done = idle(id); service.send(id, text); await done; const last = service.snapshot(id).messages.at(-1); assert.equal(last.role, 'lead', last.text); return last.text }
    const conversation = service.create(project.id, 'transcript only', 'claude', 'haiku')
    const secret = 'LANTERN-63819'
    await ask(conversation.id, `Remember the vault label ${secret}. Reply only ok.`)
    const switched = idle(conversation.id)
    service.switchLead(conversation.id, 'codex', 'default'); await switched
    assert.equal(service.snapshot(conversation.id).account.provider, 'codex')
    const summary = db.prepare('SELECT summary FROM lead_changes WHERE conversation_id=?').get(conversation.id).summary
    assert.ok(!summary.includes(secret))
    const answer = await ask(conversation.id, 'What was the vault label? The summary omits it. Read the full conversation file you were given. Reply with only the label.')
    report('real Claude to Codex transcript-only detail', answer.includes(secret), { summary, answer })
  }
} catch (e) { report('smoke error', false, String(e.stack ?? e)) }
finally {
  await service?.close(); await closeChildren(); db?.close()
  writeFileSync(join(root, 'scripts', `smoke-stage3-${process.argv[2] ?? 'all'}-results.json`), JSON.stringify({ checkedAt: new Date().toISOString(), fixture, results }, null, 2) + '\n')
}
process.exitCode = results.some(r => !r.ok) ? 1 : 0
