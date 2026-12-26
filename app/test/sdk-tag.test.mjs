import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { writeClaudeFixture } from './session-fixture.mjs'

test('official SDK tag persists with an open append writer and is read by listSessions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hanul-sdk-tag-'))
  const old = process.env.CLAUDE_CONFIG_DIR
  const home = join(root, 'claude'), cwd = join(root, 'project'), id = randomUUID()
  mkdirSync(cwd); process.env.CLAUDE_CONFIG_DIR = home
  let writer
  try {
    const file = writeClaudeFixture(home, cwd, id, 'tag probe', 'sdk-cli')
    const sdk = await import('@anthropic-ai/claude-agent-sdk')
    writer = spawn(process.execPath, ['-e', `const fs=require('fs'); const fd=fs.openSync(process.argv[1],'a'); process.stdout.write('ready'); process.on('message', () => { fs.writeSync(fd,JSON.stringify({type:'user',sessionId:process.argv[2],uuid:require('crypto').randomUUID(),isSidechain:false,entrypoint:'sdk-cli',message:{role:'user',content:'later'}})+'\\n'); process.send('written') });`, file, id], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true })
    await once(writer.stdout, 'data')
    await sdk.tagSession(id, 'hanul', { dir: cwd })
    writer.send('append'); await once(writer, 'message')
    const rows = await sdk.listSessions({ dir: cwd, includeProgrammatic: true })
    assert.equal(rows.find(s => s.sessionId === id)?.tag, 'hanul')
    assert.ok(!(await sdk.listSessions({ dir: cwd, includeProgrammatic: false })).some(s => s.sessionId === id))
    await sdk.archiveSession(id, { dir: cwd })
    assert.equal((await sdk.listSessions({ dir: cwd, includeProgrammatic: true })).find(s => s.sessionId === id)?.archived, true)
  } finally {
    if (writer && writer.exitCode === null) { writer.kill(); await once(writer, 'exit') }
    if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = old
    await rm(root, { recursive: true, force: true })
  }
})
