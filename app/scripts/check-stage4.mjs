// Prerequisite checks only. Credentials and configuration are copied into a disposable home.
import { mkdirSync, copyFileSync, existsSync, writeFileSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { tsImport } from 'tsx/esm/api'

const { spawnCli, killChild, closeChildren } = await tsImport('../src/main/adapters/process.ts', import.meta.url)
const app = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const fixture = join(app, '.tmp-test', `stage4-check-${Date.now()}`)
const onlyDisabled = process.argv.includes('--disabled-only')
const results = onlyDisabled ? JSON.parse(readFileSync(join(app, 'scripts', 'stage4-check-results.json'), 'utf8')) : { checkedAt: new Date().toISOString(), results: [] }
const logs = onlyDisabled ? readFileSync(join(app, 'scripts', 'stage4-check-last.log'), 'utf8').trimEnd().split('\n') : []
const record = (label, value) => { logs.push(JSON.stringify({ label, ...value })); console.log(label, JSON.stringify(value)) }
function copyHome(provider) {
  const home = join(fixture, `${provider}-home`)
  mkdirSync(home, { recursive: true })
  for (const name of provider === 'codex' ? ['auth.json', 'config.toml'] : ['.credentials.json', '.claude.json']) {
    const source = join(homedir(), `.${provider}`, name)
    if (existsSync(source)) copyFileSync(source, join(home, name))
  }
  return { id: `check-${provider}`, name: 'check', provider, home }
}
function project(name) { const dir = join(fixture, name); mkdirSync(dir, { recursive: true }); return dir }
async function claudeCheck() {
  const acc = copyHome('claude'), cwd = project('claude-project')
  const allowed = "node -e \"process.stdout.write('hanul_allowed')\""
  const denied = "node -e \"process.stdout.write('hanul_not_allowed')\""
  mkdirSync(join(cwd, '.claude'))
  writeFileSync(join(cwd, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { allow: [`Bash(${allowed})`] } }))
  const child = spawnCli('claude', ['-p', '--input-format=stream-json', '--output-format=stream-json', '--verbose', '--permission-prompts', 'host', '--permission-prompt-tool', 'stdio', '--model', 'haiku', '--setting-sources', 'project,local', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'], acc, cwd)
  let waiter, requests = [], messages = []
  createInterface({ input: child.stdout }).on('line', line => {
    let m; try { m = JSON.parse(line) } catch { return }
    if (m.type === 'system' && m.subtype === 'init') record('claude-init', { sessionId: m.session_id, version: m.claude_code_version })
    if (m.type === 'control_request') {
      requests.push(m.request)
      record('claude-permission', { request: m.request })
      child.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { behavior: 'deny', message: 'Probe denies non-allowed commands; stop.' } } }) + '\n')
    }
    if (m.type === 'user' || m.type === 'assistant') messages.push(m.message)
    if (m.type === 'result') waiter?.(m)
  })
  try {
    for (const [label, command] of [['allowed', allowed], ['notAllowed', denied]]) {
      requests = []; messages = []
      const result = await new Promise((ok, fail) => {
        const timer = setTimeout(() => fail(new Error('Claude timed out')), 120000)
        waiter = m => { clearTimeout(timer); ok(m) }
        child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: `Use Bash to run exactly this command once: ${command}. Do not use any other tool. If denied, stop. Reply briefly.` } }) + '\n')
      })
      const detail = { label, permissionCount: requests.length, result: result.result, messages }
      record('claude-result', detail)
      results.results.push({ check: `claude-${label}`, ...detail })
    }
  } finally { await killChild(child) }
}
class Rpc {
  constructor(acc, cwd, args = []) {
    this.pending = new Map(); this.seq = 0; this.events = []; this.approvals = []; this.onEvent = () => {}
    this.child = spawnCli('codex', ['app-server', ...args], acc, cwd)
    createInterface({ input: this.child.stdout }).on('line', line => {
      let m; try { m = JSON.parse(line) } catch { return }
      if (m.id !== undefined && !m.method) {
        const p = this.pending.get(m.id); if (p) { this.pending.delete(m.id); m.error ? p.fail(new Error(JSON.stringify(m.error))) : p.ok(m.result) }
      } else if (m.id !== undefined) {
        this.approvals.push(m)
        record('codex-request', m)
        let result = { decision: 'accept' }
        if (m.params?.proposedExecpolicyAmendment) result = { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: m.params.proposedExecpolicyAmendment } } }
        if (!/requestApproval|execCommandApproval|applyPatchApproval/.test(m.method)) {
          this.write({ id: m.id, error: { code: -32601, message: 'Probe does not support this request' } }); return
        }
        this.write({ id: m.id, result })
      } else { this.events.push(m); this.onEvent(m) }
    })
  }
  write(m) { this.child.stdin.write(JSON.stringify(m) + '\n') }
  async call(method, params = {}) {
    const id = ++this.seq
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => { this.pending.delete(id); fail(new Error(`${method} timeout`)) }, 120000)
      this.pending.set(id, { ok: r => { clearTimeout(timer); ok(r) }, fail: e => { clearTimeout(timer); fail(e) } })
      this.write({ id, method, params })
    })
  }
  async init() { const r = await this.call('initialize', { clientInfo: { name: 'hanul-prerequisite', version: '0.1.0' }, capabilities: { experimentalApi: true } }); record('codex-version', r); this.write({ method: 'initialized', params: {} }) }
  async turn(threadId, text) {
    this.events = []; this.approvals = []
    const completion = new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(new Error('Codex turn timeout')), 180000)
      this.onEvent = m => { if (m.method === 'turn/completed' && m.params.threadId === threadId) { clearTimeout(timer); ok(m.params) } }
    })
    await this.call('turn/start', { threadId, input: [{ type: 'text', text }] })
    const completed = await completion
    return { completed, approvals: this.approvals, events: this.events }
  }
  async close() { await killChild(this.child) }
}
async function codexCheck() {
  const acc = copyHome('codex'), cwd = project('codex-project')
  const rpc = onlyDisabled ? null : new Rpc(acc, cwd)
  if (rpc) try {
    await rpc.init()
    const command = "Set-Content -LiteralPath check-persistence.txt -Value ok"
    const prompt = `Execute this exact PowerShell command once: ${command}. Do not use apply_patch or alternatives. If denied, stop. Reply briefly.`
    for (const phase of ['first', 'new-thread']) {
      const start = await rpc.call('thread/start', { cwd, approvalPolicy: 'untrusted', sandbox: 'danger-full-access', developerInstructions: 'This is a tiny CLI prerequisite check. Only do the exact requested action. No delegation.', model: 'gpt-6.2-sol' })
      const result = await rpc.turn(start.thread.id, prompt)
      record(`codex-persistence-${phase}`, { threadId: start.thread.id, ...result })
      results.results.push({ check: `codex-persistence-${phase}`, threadId: start.thread.id, ...result })
    }
    const ruleDir = join(acc.home, 'rules')
    results.results.push({ check: 'codex-rule-file', exists: existsSync(join(ruleDir, 'default.rules')), text: existsSync(join(ruleDir, 'default.rules')) ? readFileSync(join(ruleDir, 'default.rules'), 'utf8') : null })
  } finally { await rpc.close() }
  for (const disabled of onlyDisabled ? [true] : [false, true]) {
    const sub = new Rpc(acc, cwd, disabled ? ['-c', 'agents.enabled=false'] : [])
    try {
      await sub.init()
      const start = await sub.call('thread/start', { cwd, developerInstructions: 'This is a tiny subagent capability check. Do not use shell or change any files.', model: 'gpt-6.2-sol' })
      const result = await sub.turn(start.thread.id, 'Use spawn_agent (or your native subagent tool) to ask one subagent to reply exactly ok, wait for it, close the subagent, and reply briefly. If no subagent tools exist, say unavailable. Do not use other tools or change files.')
      record(disabled ? 'codex-subagents-disabled' : 'codex-subagents-enabled', { threadId: start.thread.id, ...result })
      const check = disabled ? 'codex-subagents-disabled' : 'codex-subagents-enabled'
      if (onlyDisabled) results.results = results.results.filter(r => r.check !== check)
      results.results.push({ check, override: disabled ? 'agents.enabled=false' : null, threadId: start.thread.id, ...result })
    } finally { await sub.close() }
  }
}
try {
  mkdirSync(fixture, { recursive: true })
  for (const [name, check] of [['claude', claudeCheck], ['codex', codexCheck]]) {
    if (onlyDisabled && name !== 'codex') continue
    try { await check() } catch (e) { record('error', { check: name, error: String(e) }); results.results.push({ check: name, error: String(e) }) }
  }
} finally {
  await closeChildren()
  writeFileSync(join(app, 'scripts', 'stage4-check-results.json'), JSON.stringify(results, null, 2) + '\n')
  writeFileSync(join(app, 'scripts', 'stage4-check-last.log'), logs.join('\n') + '\n')
  await rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
process.exitCode = results.results.some(r => r.error) ? 1 : 0
