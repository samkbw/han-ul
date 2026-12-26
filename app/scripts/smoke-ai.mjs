// Real CLI verification. Each run uses its own project directory and never changes CLI configuration.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tsImport } from 'tsx/esm/api'

const { ClaudeAdapter } = await tsImport('../src/main/adapters/claude.ts', import.meta.url)
const { CodexAdapter } = await tsImport('../src/main/adapters/codex.ts', import.meta.url)
const { closeChildren } = await tsImport('../src/main/adapters/process.ts', import.meta.url)
const { BASE_INSTRUCTIONS } = await tsImport('../src/main/conversation/instructions.ts', import.meta.url)
const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fixture = join(appDir, '.tmp-test', `smoke-ai-${Date.now()}-${process.pid}`)
mkdirSync(fixture, { recursive: true })
const instructionsFile = join(fixture, 'base-instructions.txt')
writeFileSync(instructionsFile, BASE_INSTRUCTIONS, 'utf8')
const results = []
const sessions = new Set()
const report = (provider, test, detail) => {
  results.push({ provider, test, ok: true, detail })
  console.log(`SMOKE PASS ${provider} ${test}: ${detail}`)
}

async function turn(session, prompt) {
  const running = (async () => {
    let response = ''
    let done = false
    for await (const event of session.send(prompt)) {
      if (event.t === 'text') response += event.delta
      if (event.t === 'done') { response = event.text; done = true }
      if (event.t === 'error') throw new Error(`${event.code}: ${event.message}`)
    }
    assert.ok(done, 'Turn ended without a done event')
    return response
  })()
  let timer
  try {
    return await Promise.race([running, new Promise((_, reject) => {
      timer = setTimeout(() => { void session.close(); reject(new Error('Turn timed out after 180 seconds')) }, 180000)
    })])
  } finally { clearTimeout(timer) }
}

async function verify(provider, Adapter) {
  const adapter = new Adapter()
  const acc = { id: `smoke-${provider}`, provider, name: `${provider} smoke`, home: join(homedir(), `.${provider}`) }
  const installed = await adapter.checkInstalled()
  assert.ok(installed.installed, `${provider} is not installed`)
  assert.equal(await adapter.loginStatus(acc), 'ok', `${provider} is not logged in`)
  report(provider, 'installation and login', installed.version)
  const cwd = join(fixture, provider)
  mkdirSync(cwd)
  const options = { acc, cwd, role: 'lead', instructions: BASE_INSTRUCTIONS, instructionsFile }
  let session = await adapter.open(options)
  sessions.add(session)
  const first = await turn(session, 'Reply with just: hi')
  assert.match(first, /\bhi\b/i)
  assert.ok(session.sessionId)
  report(provider, 'initial reply', JSON.stringify(first))
  const resumeId = session.sessionId
  await session.close()
  sessions.delete(session)
  session = await adapter.open({ ...options, resumeId })
  sessions.add(session)
  const resumed = await turn(session, 'What did I ask you in my previous message? One short sentence.')
  assert.equal(session.sessionId, resumeId)
  assert.match(resumed, /hi/i)
  report(provider, 'resume after process restart', JSON.stringify(resumed))
  const target = join(cwd, 'permission.txt')
  let answer = 'deny'
  let requested = 0
  session.onPermission(async request => {
    requested++
    console.log(`SMOKE APPROVAL ${provider} ${answer} ${request.kind} ${request.tool}`)
    return answer
  })
  // A direct command is used for Codex because danger-full-access can apply a patch without approval.
  const creation = provider === 'codex'
    ? `Run this exact PowerShell command once: Set-Content -LiteralPath '${target.replaceAll("'", "''")}' -Value 'x' -NoNewline. Do not use apply_patch or any other tool. If permission is denied, stop immediately without alternatives. Do not ask me questions.`
    : `Use Write once to create '${target}' containing x. If permission is denied, stop immediately without alternatives. Do not ask me questions.`
  await turn(session, creation)
  assert.ok(requested > 0, 'No permission request was observed for deny')
  assert.equal(existsSync(target), false, 'File was created despite deny')
  report(provider, 'file creation denied', `${requested} approval request(s); file absent`)
  answer = 'allow'
  requested = 0
  await turn(session, `Permission is now allowed. ${creation}`)
  assert.ok(requested > 0, 'No permission request was observed for allow')
  assert.equal(existsSync(target), true, 'File was not created after allow')
  assert.equal(readFileSync(target, 'utf8').trim(), 'x')
  report(provider, 'file creation allowed', `${requested} approval request(s); file contains x`)
  await session.close()
  sessions.delete(session)
}

try {
  for (const [provider, Adapter] of [['claude', ClaudeAdapter], ['codex', CodexAdapter]]) {
    if (process.argv[2] && process.argv[2] !== provider) continue
    try { await verify(provider, Adapter) }
    catch (e) {
      results.push({ provider, test: 'verification', ok: false, detail: e.message })
      console.error(`SMOKE FAIL ${provider}: ${e.stack ?? e}`)
      for (const session of sessions) await session.close()
      sessions.clear()
    }
  }
} finally {
  for (const session of sessions) await session.close()
  await closeChildren()
  await rm(fixture, { recursive: true, force: true })
  const reportFile = join(appDir, 'scripts', 'smoke-ai-results.json')
  const previous = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, 'utf8')).results : []
  const tested = new Set(results.map(result => result.provider))
  writeFileSync(reportFile, JSON.stringify({ checkedAt: new Date().toISOString(), results: [
    ...previous.filter(result => !tested.has(result.provider)), ...results
  ] }, null, 2) + '\n', 'utf8')
  console.log(`SMOKE SUMMARY ${JSON.stringify(results)}`)
}
process.exitCode = results.some(r => !r.ok) ? 1 : 0
