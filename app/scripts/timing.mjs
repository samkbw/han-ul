import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { ClaudeAdapter } from '../src/main/adapters/claude.ts'
import { CodexAdapter } from '../src/main/adapters/codex.ts'
import { spawnCli, closeChildren } from '../src/main/adapters/process.ts'
import { TurnTiming, turnTiming } from '../src/main/adapters/timing.ts'
const phase = process.argv[2] ?? 'before'
const report = []
const cwd = fileURLToPath(new URL('./timing-work', import.meta.url))
mkdirSync(cwd, { recursive: true })
try {
  for (const [provider, Adapter] of [['claude', ClaudeAdapter], ['codex', CodexAdapter]]) {
    if (process.argv[3] && process.argv[3] !== provider) continue
    const nativeCodex = join(homedir(), 'AppData/Roaming/npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe')
    const adapter = new Adapter((bin, args, account, dir) => spawnCli(bin === 'codex' ? nativeCodex : bin, args, account, dir))
    const acc = { id: `timing-${provider}`, provider, name: '속도 측정', home: join(homedir(), `.${provider}`) }
    if (!(await adapter.checkInstalled()).installed || await adapter.loginStatus(acc) !== 'ok') { report.push({ provider, error: '설치 또는 로그인 확인 실패' }); continue }
    const efforts = await adapter.listEfforts(acc)
    console.log('EFFORTS', provider, efforts)
    for (const role of ['lead', 'worker']) {
      for (let turn = 1; turn <= 2; turn++) {
        let session, timer
        let timing
        try {
          const options = { acc, cwd, role, model: provider === 'claude' ? 'haiku' : 'default', instructions: 'Reply briefly. Do not use tools.' }
          // A process opened before the send simulates selecting a conversation.
          if (phase === 'after') { session = await adapter.open(options); await new Promise(r => setTimeout(r, 1200)) }
          timing = new TurnTiming(`${phase} ${provider} ${role} ${turn}`)
          await turnTiming.run(timing, async () => {
            if (!session) session = await adapter.open(options)
            else timing.mark('process-ready')
            let done = false
            await Promise.race([(async () => {
              for await (const event of session.send('Reply with only OK.')) {
                timing.mark('first-event')
                if (event.t === 'text') timing.mark('first-text')
                if (event.t === 'error') throw new Error(event.message)
                if (event.t === 'done') done = true
              }
              if (!done) throw new Error('완료 이벤트 없음')
            })(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('90초 초과')), 90000) })])
          })
          report.push({ provider, role, turn, ...timing.marks })
        } catch (error) { report.push({ provider, role, turn, ...timing?.marks, error: String(error) }) }
        finally { clearTimeout(timer); await session?.close() }
      }
    }
  }
} finally {
  await closeChildren()
  const file = fileURLToPath(new URL(`./timing-${phase}.json`, import.meta.url))
  const previous = process.argv[3] && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).filter(row => row.provider !== process.argv[3]) : []
  writeFileSync(file, JSON.stringify([...previous, ...report], null, 2))
  console.log(JSON.stringify(report, null, 2))
}
