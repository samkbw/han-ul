// Manual isolated write probe; never copies credentials or writes a real account.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { CodexAdapter } from '../src/main/adapters/codex'
import { accountEnv, resolveCli, type SpawnCli } from '../src/main/adapters/process'
import type { ProgramSettingsSession } from '../src/shared/ipc-types'

const children: ReturnType<typeof spawn>[] = []
const isolatedSpawn: SpawnCli = (bin, args, acc, cwd) => {
  const launch = resolveCli(bin, args, accountEnv(acc))
  const child = spawn(launch.executable, launch.args, { env: launch.env, cwd, windowsHide: true, stdio: 'pipe' })
  children.push(child)
  return child
}
async function main() {
for (const provider of ['claude', 'codex'] as const) {
  const root = mkdtempSync(path.join(tmpdir(), `hanul-step3-${provider}-`))
  const adapter = provider === 'claude' ? new ClaudeAdapter(isolatedSpawn) : new CodexAdapter(isolatedSpawn)
  let session: Awaited<ReturnType<typeof adapter.open>> | undefined
  const deadline = setTimeout(() => { for (const c of children) c.kill() }, 45000)
  try {
    session = await adapter.open({ acc: { id: 'isolated', name: 'isolated', provider, home: root }, cwd: root, role: 'lead', instructions: '' })
    const controls = session as typeof session & ProgramSettingsSession
    console.log(provider, 'read', JSON.stringify(await controls.readSettings()))
    await controls.writeSettings('model', provider === 'claude' ? 'haiku' : 'isolated-model')
    await controls.writeSettings('effort', 'low')
    if (provider === 'claude') {
      const events = []
      for await (const event of session.send('/config model=haiku')) events.push(event)
      console.log('claude /config response', JSON.stringify(events))
    }
    console.log(provider, 'applied', JSON.stringify(await controls.readSettings()))
    const file = path.join(root, provider === 'claude' ? 'settings.json' : 'config.toml')
    console.log(provider, 'file', file, existsSync(file) ? readFileSync(file, 'utf8') : 'not written')
    if (provider === 'codex') {
      await controls.writeSettings('model', 'default')
      await controls.writeSettings('effort', 'default')
      console.log(provider, 'reset', JSON.stringify(await controls.readSettings()), readFileSync(file, 'utf8'))
    }
  } catch (error) { console.log(provider, 'ERROR', String(error)) }
  finally {
    clearTimeout(deadline)
    await session?.close()
    for (const child of children) if (child.exitCode === null) child.kill()
    if (!path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep)) throw new Error('Invalid temporary path')
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    console.log(provider, 'temporary directory removed', !existsSync(root))
  }
}

}
void main()
