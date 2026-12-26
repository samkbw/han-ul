// Manual real-adapter probe. Bundle with esbuild (platform node, packages external), then run with Electron and ELECTRON_RUN_AS_NODE=1.
// Claude uses --no-session-persistence; Codex starts ephemeral threads. New-process resume is expected to lack a rollout.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import path from 'node:path'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import { accountEnv, resolveCli, type SpawnCli } from '../src/main/adapters/process'

const prompt = 'If you were given a secret word, reply with exactly it; otherwise reply NONE.'
async function main() {
  for (const provider of ['claude', 'codex'] as const) {
    const cwd = mkdtempSync(path.join(tmpdir(), `hanul-note-real-${provider}-`))
    const messages: any[] = [], received: any[] = []
    const launch: SpawnCli = (bin, args, acc, workdir) => {
      if (provider === 'claude') args = [...args, '--no-session-persistence']
      const cli = resolveCli(bin, args, accountEnv(acc))
      console.log('LAUNCH', bin, cli.executable, cli.args, workdir)
      const child = spawn(cli.executable, cli.args, { cwd: workdir, env: { ...cli.env, CLAUDECODE: '' }, stdio: 'pipe', windowsHide: true })
      child.stderr.on('data', chunk => console.error('CLI STDERR', String(chunk)))
      child.on('error', e => console.error('CLI ERROR', e))
      const original = child.stdin.write.bind(child.stdin)
      child.stdin.write = ((chunk: any, ...rest: any[]) => {
        let value = String(chunk)
        try {
          const m = JSON.parse(value)
          if (m.method === 'thread/start' || m.method === 'thread/resume') { m.params.ephemeral = true; m.params.approvalPolicy = 'never'; m.params.sandbox = 'read-only' }
          messages.push(m)
          value = JSON.stringify(m) + '\n'
        } catch {}
        return original(value, ...rest)
      }) as typeof child.stdin.write
      let buffer = ''
      child.stdout.on('data', chunk => { buffer += chunk; let n; while ((n = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, n); buffer = buffer.slice(n + 1); try { received.push(JSON.parse(line)); console.log('CLI EVENT', line.slice(0, 400)) } catch {} } })
      return child
    }
    const adapter = provider === 'claude' ? new ClaudeAdapter(launch) : new CodexAdapter(launch)
    const session = await adapter.open({ acc: { id: 'real', name: provider, provider, home: path.join(homedir(), `.${provider}`) }, cwd, role: 'lead', instructions: '', ...(provider === 'claude' ? { model: 'haiku' } : {}) })
    const timer = setTimeout(() => { void session.close() }, 120000)
    let approvals = 0
    session.onPermission(async () => { approvals++; return 'deny' })
    try {
      await session.ready
      const events = []
      for await (const event of session.send(prompt, { note: 'SECRET WORD IS PELICAN-42' })) events.push(event)
      const done = events.find(e => e.t === 'done')
      assert.equal(done?.t === 'done' ? done.text.trim() : undefined, 'PELICAN-42', JSON.stringify(events))
      const user = events.find(e => e.t === 'user')
      assert.equal(user?.t === 'user' ? user.text : undefined, prompt)
      assert.equal(approvals, 0)
      assert.ok(!received.some(m => m.method && /approval|trust/i.test(m.method)))
      console.log('REAL PASS', provider, JSON.stringify({ reply: done, user, approvals, cwd, executable: process.execPath }))
    } finally { clearTimeout(timer); await session.close() }
    if (provider === 'codex') {
      try {
        const resumed = await adapter.open({ acc: { id: 'real', name: provider, provider, home: path.join(homedir(), '.codex') }, cwd, role: 'lead', instructions: '', resumeId: session.sessionId })
        await resumed.close()
        throw new Error('Unexpected resume of an ephemeral thread')
      } catch (error) {
        assert.match(String(error), /no rollout|not found|does not exist/i)
        console.log('EPHEMERAL RESUME LIMIT', String(error))
      }
    }
  }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
