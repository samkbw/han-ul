import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve, join } from 'node:path'
import { tsImport } from 'tsx/esm/api'

const { ClaudeAdapter } = await tsImport('../src/main/adapters/claude.ts', import.meta.url)
const { CodexAdapter } = await tsImport('../src/main/adapters/codex.ts', import.meta.url)
const { spawnCli, closeChildren } = await tsImport('../src/main/adapters/process.ts', import.meta.url)
const root = resolve('.tmp-test', `ui-fixes-real-${Date.now()}`)
mkdirSync(root, { recursive: true })
const results = []
const trackedSpawn = (bin, args, acc, cwd) => {
  const child = spawnCli(bin, args, acc, cwd)
  let buffer = ''
  child.stdout.on('data', chunk => {
    buffer += chunk
    let i
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 1)
      try {
        const m = JSON.parse(line)
        if (m.result?.thread) results.push({ provider: 'codex', effectivePolicy: m.result.approvalPolicy, effectiveSandbox: m.result.sandbox })
        if (m.method === 'item/completed' && m.params.item?.type === 'commandExecution') results.push({ provider: 'codex', command: m.params.item.command, status: m.params.item.status, output: m.params.item.aggregatedOutput })
        if (bin === 'claude' && m.type === 'user') {
          for (const block of m.message?.content ?? []) if (block.type === 'tool_result') results.push({ provider: 'claude', toolResult: block.content, error: block.is_error })
        }
      } catch { /* Only protocol lines are inspected. */ }
    }
  })
  return child
}
async function run(provider) {
  const cwd = join(root, provider); mkdirSync(cwd)
  const acc = { id: `real-${provider}`, name: `${provider} 기본 계정`, provider, home: join(homedir(), `.${provider}`) }
  if (provider === 'claude') {
    mkdirSync(join(cwd, '.claude'))
    writeFileSync(join(cwd, '.claude/settings.json'), JSON.stringify({ permissions: { allow: ['Bash(echo hi)'], ask: ['Bash(echo approval-check)'] } }, null, 2))
  } else writeFileSync(join(cwd, 'hello.txt'), 'hello')
  const adapter = provider === 'codex' ? new CodexAdapter(trackedSpawn, join(root, 'fallback.json'), message => results.push({ notice: message })) : new ClaudeAdapter(trackedSpawn)
  const session = await adapter.open({ acc, cwd, role: 'lead', instructions: '', ...(provider === 'claude' ? { model: 'haiku' } : {}) })
  const permissions = []
  session.onPermission(async request => { permissions.push({ tool: request.tool, command: request.detail }); return 'allow' })
  const timer = setTimeout(() => { void session.close() }, 180000)
  try {
    const prompt = provider === 'codex'
      ? 'Run one PowerShell command to list the files in the current folder. Do not read file contents or inspect any parent folders. Then reply with just the file names.'
      : 'Use Bash to run exactly `echo hi` once, then use Bash to run exactly `echo approval-check` once. Do not combine them into one command. Do not use other tools. Then say done.'
    let reply = ''
    for await (const event of session.send(prompt)) {
      if (event.t === 'done') reply = event.text
      if (event.t === 'error') results.push({ provider, error: event.message })
    }
    results.push({ provider, permissions, popups: permissions.length, reply })
  } finally { clearTimeout(timer); await session.close() }
}
try {
  for (const provider of ['codex', 'claude']) {
    try { await run(provider) } catch (e) { results.push({ provider, error: String(e) }) }
  }
} finally {
  await closeChildren()
  writeFileSync(join(root, 'results.json'), JSON.stringify(results, null, 2))
  console.log('RESULTS ' + JSON.stringify(results))
  console.log('EVIDENCE ' + join(root, 'results.json'))
}
