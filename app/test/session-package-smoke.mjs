import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { resolve, join } from 'node:path'
import { homedir } from 'node:os'

const root = resolve(import.meta.dirname, '..')
const executable = join(root, 'dist/win-unpacked/Han-ul.exe')
const reader = join(root, 'dist/win-unpacked/resources/app.asar/out/main/session-reader.js')
const original = process.env.CLAUDE_CONFIG_DIR
function request(home, action, sessionId) {
  return new Promise((resolveResult, reject) => {
    const child = fork(reader, [], { execPath: executable, execArgv: [], windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLAUDE_CONFIG_DIR: home }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    let data, error
    const timer = setTimeout(() => { error = new Error('Packaged session reader timed out'); child.kill() }, 30000)
    child.once('message', result => { data = result.data; if (result.error) error = new Error(result.error) })
    child.once('error', reject)
    child.once('exit', code => { clearTimeout(timer); error ? reject(error) : code === 0 ? resolveResult(data) : reject(new Error(`Reader exited ${code}`)) })
    child.send({ action, cwd: resolve(root, '..'), sessionId })
  })
}
const [sessions, empty] = await Promise.all([
  request(join(homedir(), '.claude'), 'list'),
  request(join(root, 'test', `nonexistent-account-${process.pid}`), 'list')
])
assert.ok(sessions.length > 0)
assert.deepEqual(empty, [])
assert.equal(process.env.CLAUDE_CONFIG_DIR, original)
const messages = await request(join(homedir(), '.claude'), 'read', sessions[0].sessionId)
assert.ok(messages.length > 0)
console.log(JSON.stringify({ packagedAsarList: sessions.length, packagedAsarRead: messages.length, concurrentAccountEnvironmentsIsolated: true, readersStopped: true }))
