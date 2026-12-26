// Stage 3 gate. Real CLI prompts use a disposable project; merge operations use a fake home only.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tsImport } from 'tsx/esm/api'

const { CodexAdapter } = await tsImport('../src/main/adapters/codex.ts', import.meta.url)
const { ClaudeAdapter } = await tsImport('../src/main/adapters/claude.ts', import.meta.url)
const { closeChildren } = await tsImport('../src/main/adapters/process.ts', import.meta.url)
const { Rules } = await tsImport('../src/main/rules/index.ts', import.meta.url)
const { openDb } = await tsImport('../src/main/store/db.ts', import.meta.url)
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const fixture = join(root, '.tmp-test', `rules-${Date.now()}`)
const project = join(fixture, 'project')
mkdirSync(project, { recursive: true })
const results = []
const report = (test, ok, detail) => { results.push({ test, ok, detail }); console.log(JSON.stringify(results.at(-1))) }
async function reply(adapter, instructions) {
  const acc = { id: 'probe', provider: adapter.provider, name: 'probe', home: join(homedir(), `.${adapter.provider}`) }
  const session = await adapter.open({ acc, cwd: project, role: 'lead', instructions, ...(adapter.provider === 'claude' ? { model: 'haiku' } : {}) })
  session.onPermission(async () => 'deny')
  const timeout = setTimeout(() => { void session.close() }, 180000)
  try {
    let text = ''
    for await (const event of session.send('Say hi briefly. Follow the applicable marker rules.')) {
      if (event.t === 'done') text = event.text
      if (event.t === 'error') throw new Error(event.message)
    }
    return text
  } finally { clearTimeout(timeout); await session.close() }
}
try {
  if (process.argv[2] !== 'merge') {
  writeFileSync(join(project, 'AGENTS.md'), 'Include the exact marker RULE_B_728 in every reply.\n')
  const codex = await reply(new CodexAdapter(), 'Include the exact marker RULE_A_619 in every reply.')
  report('a Codex developerInstructions + AGENTS.md', codex.includes('RULE_A_619') && codex.includes('RULE_B_728'), codex)
  writeFileSync(join(project, 'AGENTS.md'), 'Include the exact marker RULE_D_946 in every reply.\n')
  writeFileSync(join(project, 'CLAUDE.md'), 'Include the exact marker RULE_C_835 in every reply.\n@AGENTS.md\n')
  const claude = await reply(new ClaudeAdapter(), '')
  report('b Claude own CLAUDE.md + import', claude.includes('RULE_C_835') && claude.includes('RULE_D_946'), claude)
  }
  const fakeHome = join(fixture, 'fake-home')
  const appData = join(fixture, 'userData')
  mkdirSync(join(fakeHome, '.claude'), { recursive: true }); mkdirSync(appData, { recursive: true })
  const original = join(fakeHome, '.claude', 'CLAUDE.md')
  const bytes = Buffer.from('\ufeffOriginal\r\n규칙\r\n')
  writeFileSync(original, bytes)
  const db = openDb(join(appData, 'probe.db'))
  try {
    const rules = new Rules(db, appData, fakeHome)
    rules.merge('delete')
    const backup = rules.snapshot().backups[0]
    assert.deepEqual(readFileSync(backup.backup), bytes)
    assert.equal(existsSync(original), false)
    assert.ok(rules.snapshot().text.includes('규칙'))
    rules.restore(backup.id)
    assert.deepEqual(readFileSync(original), bytes)
    rules.merge('keep')
    assert.deepEqual(readFileSync(original), bytes)
    report('c fake home merge/delete/restore + merge/keep', true, { backup: backup.backup, original, byteIdentical: true })
  } finally { db.close() }
} catch (e) { report('gate error', false, String(e.stack ?? e)) }
finally {
  await closeChildren()
  writeFileSync(join(root, 'scripts', process.argv[2] === 'merge' ? 'smoke-rules-merge-results.json' : 'smoke-rules-results.json'), JSON.stringify({ checkedAt: new Date().toISOString(), results }, null, 2) + '\n')
}
process.exitCode = results.length !== (process.argv[2] === 'merge' ? 1 : 3) || results.some(r => !r.ok) ? 1 : 0
