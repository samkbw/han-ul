import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import path from 'node:path'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import { detectCodexFeatures } from '../src/main/adapters/codexFeatures'
import { accountEnv, resolveCli, type SpawnCli } from '../src/main/adapters/process'
import { initLog } from '../src/main/log'
import type { PermissionRequest, PermissionAnswer } from '../src/main/adapters/types'

const evidence: any[] = []
const logDir = mkdtempSync(path.join(tmpdir(), 'hanul-cards-real-'))
initLog(logDir)
const output = path.resolve(`test/cards-real-${process.argv[2] ?? 'all'}-evidence.json`)
const save = () => writeFileSync(output, JSON.stringify({ logDir, evidence }, null, 2), 'utf8')
const launch: SpawnCli = (bin, args, acc, cwd) => {
  if (bin === 'claude') args = [...args, '--no-session-persistence']
  const cli = resolveCli(bin, args, accountEnv(acc))
  const child = spawn(cli.executable, cli.args, { cwd, env: { ...cli.env, CLAUDECODE: '' }, windowsHide: true, stdio: 'pipe' })
  const original = child.stdin.write.bind(child.stdin)
  child.stdin.write = ((chunk: any, ...rest: any[]) => {
    let value = String(chunk)
    try {
      const m = JSON.parse(value)
      if (m.method === 'thread/start') { m.params.ephemeral = true; m.params.approvalPolicy = 'never'; m.params.sandbox = 'read-only' }
      if (m.method === 'thread/inject_items') evidence.push({ injectStart: Date.now(), params: m.params })
      value = JSON.stringify(m) + '\n'
    } catch {}
    return original(value, ...rest)
  }) as typeof child.stdin.write
  return child
}
async function run(provider: 'claude' | 'codex', name: string, prompt: string, handler: (r: PermissionRequest) => Promise<PermissionAnswer>, plan = false, note?: string) {
  const started = Date.now(), cwd = mkdtempSync(path.join(tmpdir(), 'hanul-card-cwd-'))
  const acc = { id: 'real', name: provider, provider, home: path.join(homedir(), `.${provider}`) }
  const features = provider === 'codex' ? await detectCodexFeatures(launch, acc, path.join(logDir, 'codex-features.json')) : undefined
  const adapter = provider === 'claude' ? new ClaudeAdapter(launch) : new CodexAdapter(launch, undefined, message => { evidence.push({ notice: message }); save() }, undefined, async () => features!)
  const session = await adapter.open({ acc, cwd, role: 'lead', instructions: 'Follow the user exactly. Do not use filesystem or shell tools. Do not write any files. Tool calls requested by the user are required.', ...(provider === 'claude' ? { model: 'haiku' } : {}) })
  const timer = setTimeout(() => { void session.close() }, 180000)
  const requests: any[] = [], events: any[] = []
  session.onPermission(async r => {
    const answer = await handler(r)
    requests.push({ tool: r.tool, card: r.card, answer }); save()
    return answer
  })
  try {
    await session.ready
    if (plan) await session.setPermissionMode!('plan')
    for await (const event of session.send(prompt, { note })) events.push(event)
    const state = await session.readPermissionMode?.()
    const result = { provider, name, cwd, requests, events, state, features: features?.enabled, durationMs: Date.now() - started }
    evidence.push(result); save(); console.log('REAL RESULT', JSON.stringify(result))
    assert.ok(events.some(e => e.t === 'done'), JSON.stringify(events))
    if (name === 'note') {
      assert.equal(events.find(e => e.t === 'done')?.text.trim(), 'PELICAN-42')
      assert.equal(events.find(e => e.t === 'user')?.text, prompt)
    } else assert.ok(requests.some(r => r.card), 'No official question/plan request received')
    return result
  } finally { clearTimeout(timer); await session.close() }
}
async function main() {
  save()
  const selected = process.argv[2] ?? 'all'
  if (selected === 'all' || selected === 'A') await run('codex', 'note', 'If you were given a secret word, reply with exactly it; otherwise reply NONE.', async () => 'deny', false, 'SECRET WORD IS PELICAN-42')
  if (selected === 'all' || selected === 'B' || selected === 'Bq') {
    for (const kind of ['single', 'multi', 'other']) {
      const result = await run('claude', kind, `Call AskUserQuestion now with exactly one question "Which colors?", header "Colors", options Red (warm), Blue (cool), Green (natural), multiSelect ${kind === 'multi'}. After the tool returns, reply with the exact user answer. Do not answer without calling AskUserQuestion.`, async r => r.card?.type === 'question' ? { decision: 'allow', answers: Object.fromEntries(r.card.questions.map(q => [q.question, kind === 'multi' ? q.options!.slice(0, 2).map(o => o.label) : kind === 'other' ? ['PELICAN custom'] : [q.options![1].label]])) } : 'deny')
      const text = result.events.filter(e => e.t === 'text' || e.t === 'reply' || e.t === 'done').map(e => e.text ?? e.delta).join(' ')
      for (const expected of kind === 'multi' ? ['Red', 'Blue'] : kind === 'other' ? ['PELICAN custom'] : ['Blue']) assert.ok(text.includes(expected), text)
    }
    if (selected !== 'Bq') for (const approve of [true, false]) await run('claude', approve ? 'plan-approve' : 'plan-feedback', 'Call ExitPlanMode now. Pass plan "Return the word READY without changing any files" in the tool input if accepted. No filesystem tools, no plan file needed. After approval reply READY. If denied, repeat the user feedback verbatim and stop, without asking approval again.', async r => r.card?.type === 'plan' ? approve ? { decision: 'allow' } : { decision: 'deny', message: 'Please use PELICAN feedback instead.' } : 'deny', true)
  }
  if (selected === 'all' || selected === 'C') await run('codex', 'plan-question', 'Use request_user_input to ask me to choose Red or Blue. After I answer, give a brief plan incorporating my exact answer. Do not execute anything.', async r => r.card?.type === 'question' ? { decision: 'allow', answers: Object.fromEntries(r.card.questions.map(q => [q.id!, ['Blue']])) } : 'deny', true)
}
main().catch(e => { evidence.push({ error: String(e) }); save(); console.error(e); process.exitCode = 1 })
