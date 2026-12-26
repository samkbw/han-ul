import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import { accountEnv, resolveCli, type SpawnCli } from '../src/main/adapters/process'
import type { ActiveInputSession, ProgramSettingsSession } from '../src/shared/ipc-types'
const cwd = path.resolve('..'), children: ReturnType<typeof spawn>[] = []
const spawnFn: SpawnCli = (bin, args, account, dir) => {
  const launch = resolveCli(bin, args, accountEnv(account))
  const child = spawn(launch.executable, launch.args, { cwd: dir, env: launch.env, windowsHide: true, stdio: 'pipe' }); children.push(child); return child
}
async function main() {
  for (const provider of (process.argv.includes('--isolated-only') ? [] : ['claude', 'codex']) as ('claude' | 'codex')[]) {
    const adapter = provider === 'claude' ? new ClaudeAdapter(spawnFn) : new CodexAdapter(spawnFn)
    let session: Awaited<ReturnType<typeof adapter.open>> | undefined
    const timer = setTimeout(() => { for (const child of children) if (child.exitCode === null) child.kill() }, 95000)
    try {
      session = await adapter.open({ acc: { id: provider, name: provider, home: path.join(homedir(), `.${provider}`), provider }, cwd, role: 'lead', instructions: '', ...(provider === 'claude' ? { model: 'haiku' } : {}) })
      await session.ready
      const events: any[] = []
      const reading = (async () => { for await (const event of session!.send('Reply only FIRST. Do not use tools.')) events.push(event) })()
      await new Promise(resolve => setTimeout(resolve, 300))
      await (session as typeof session & ActiveInputSession).enqueue('Reply only SECOND. Do not use tools.')
      await reading
      assert.equal(events.some(e => e.t === 'error'), false, JSON.stringify(events))
      assert.ok(events.filter(e => e.t === 'done').length >= (provider === 'claude' ? 2 : 1))
      console.log(JSON.stringify({ provider, runningInput: 'passed', doneCount: events.filter(e => e.t === 'done').length, sessionId: session.sessionId }))
    } catch (e) { console.log(JSON.stringify({ provider, error: String(e) })) }
    finally { clearTimeout(timer); await session?.close() }
  }
  const temporary = mkdtempSync(path.join(tmpdir(), 'hanul-step4-empty-'))
  let session: Awaited<ReturnType<ClaudeAdapter['open']>> | undefined
  const timer = setTimeout(() => { for (const child of children) if (child.exitCode === null) child.kill() }, 30000)
  try {
    session = await new ClaudeAdapter(spawnFn).open({ acc: { id: 'empty', name: 'empty', provider: 'claude', home: temporary }, cwd: temporary, role: 'lead', instructions: '' })
    await (session as typeof session & ProgramSettingsSession).writeSettings('model', 'haiku')
    const file = path.join(temporary, 'settings.json')
    console.log(JSON.stringify({ emptyConfigModelPersistence: existsSync(file) ? readFileSync(file, 'utf8') : 'not written' }))
    const reader = spawn(process.execPath, ['--input-type=module', '-e', `import { getSessionMessages } from '@anthropic-ai/claude-agent-sdk'; console.log(JSON.stringify(await getSessionMessages(${JSON.stringify(session.sessionId)}, {dir:${JSON.stringify(temporary)}})))`], { cwd: process.cwd(), env: { ...process.env, CLAUDE_CONFIG_DIR: temporary }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    children.push(reader)
    reader.stdout.on('data', data => console.log('isolated official messages', String(data)))
    await new Promise(resolve => reader.once('exit', resolve))
  } catch (e) { console.log(JSON.stringify({ emptyConfigModelPersistence: 'unverified', error: String(e) })) }
  finally {
    clearTimeout(timer); await session?.close()
    for (const child of children) if (child.exitCode === null) child.kill()
    assert.ok(path.resolve(temporary).startsWith(path.resolve(tmpdir()) + path.sep))
    await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
void main()
