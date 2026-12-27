import './helpers/i18n'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { claudeInThread } from '../src/main/sessions'

const dir = mkdtempSync(path.join(tmpdir(), 'hanul-thread-'))
const script = (name: string, body: string) => { const file = path.join(dir, name); writeFileSync(file, `import { parentPort, workerData } from 'node:worker_threads'\n${body}`); return file }
const echo = script('echo.mjs', `parentPort.postMessage({ data: [process.env.CLAUDE_CONFIG_DIR, workerData.action] })`)
test.after(() => rmSync(dir, { recursive: true, force: true }))

test('session reader thread gets its own account folder and never changes the main env', async () => {
  const before = process.env.CLAUDE_CONFIG_DIR
  const [a, b] = await Promise.all([
    claudeInThread(echo, { ...process.env, CLAUDE_CONFIG_DIR: 'C:/acc-a' }, { action: 'list' }),
    claudeInThread(echo, { ...process.env, CLAUDE_CONFIG_DIR: 'C:/acc-b' }, { action: 'read' })
  ])
  assert.deepEqual(a, ['C:/acc-a', 'list'])
  assert.deepEqual(b, ['C:/acc-b', 'read'])
  assert.equal(process.env.CLAUDE_CONFIG_DIR, before)
})

test('session reader thread passes official errors through', async () => {
  const failing = script('fail.mjs', `parentPort.postMessage({ error: 'Error: 공식 세션 목록을 지원하지 않습니다.' })`)
  await assert.rejects(claudeInThread(failing, process.env, {}), /공식 세션 목록을 지원하지 않습니다/)
})

test('session reader thread is stopped after the timeout and does not block the main loop', async () => {
  const hang = script('hang.mjs', `const end = Date.now() + 60000; while (Date.now() < end) {}`)
  let maxLag = 0, last = Date.now()
  const timer = setInterval(() => { const now = Date.now(); maxLag = Math.max(maxLag, now - last - 20); last = now }, 20)
  try { await assert.rejects(claudeInThread(hang, process.env, {}, 500), /timed out/) } finally { clearInterval(timer) }
  assert.ok(maxLag < 300, `main loop lag ${maxLag}ms`)
})
