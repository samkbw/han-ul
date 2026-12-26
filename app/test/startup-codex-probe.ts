import { CodexAdapter } from '../src/main/adapters/codex'
import { spawnCli } from '../src/main/adapters/process'
import { homedir } from 'node:os'
import path from 'node:path'

let exit: Promise<number | null> | undefined
const adapter = new CodexAdapter((bin, args, account, cwd) => {
  console.log('READ_ONLY_COMMAND', bin, JSON.stringify(args))
  const child = spawnCli(bin, args, account, cwd)
  exit = new Promise(resolve => child.once('exit', resolve))
  return child
})
async function main() {
  const models = await adapter.listModels({ id: 'probe', provider: 'codex', name: 'probe', home: path.join(homedir(), '.codex') })
  console.log('MODEL_LIST_SUCCESS', models.length)
  console.log('EXIT_AFTER_ADAPTER_CLOSE', await exit)
}
void main().catch(e => { console.error(e); process.exitCode = 1 })
