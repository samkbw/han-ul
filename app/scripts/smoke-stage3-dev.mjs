import { cleanEnv } from './clean-env.mjs'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const env = cleanEnv()
const child = spawn(process.execPath, ['scripts/dev.mjs'], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
let output = '', stopping = false
let ready = false, registered = false
const stop = async () => {
  if (stopping) return
  stopping = true
  clearTimeout(timer)
  await new Promise(resolve => {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
    killer.once('exit', resolve); killer.once('error', resolve)
  })
}
const collect = chunk => {
  output += String(chunk); process.stdout.write(chunk)
  ready ||= output.includes('window shown')
  registered ||= output.includes('stage 3 IPC registered: accounts, rules, storage')
  if (ready && registered) void stop()
}
child.stdout.on('data', collect); child.stderr.on('data', collect)
const timer = setTimeout(() => { void stop() }, 60000)
await new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject) })
clearTimeout(timer)
writeFileSync(join(root, 'scripts', 'smoke-stage3-dev-last.log'), output)
writeFileSync(join(root, 'scripts', 'smoke-stage3-dev-results.json'), JSON.stringify({ ready, registered, errors: output.split('\n').filter(l => /\bERROR\b|uncaught|unhandled rejection/.test(l)) }, null, 2) + '\n')
process.exitCode = ready && registered && !/\bERROR\b|uncaught|unhandled rejection/.test(output) ? 0 : 1
