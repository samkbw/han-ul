import { cleanEnv } from './clean-env.mjs'
// npm run dev: electron-vite dev 실행 + 출력(stdout/stderr)을 프로젝트 루트 logs/server.log 에도 남긴다.
import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const logDir = resolve(appDir, '..', 'logs')
mkdirSync(logDir, { recursive: true })
// 기존 out/ 을 먼저 지운다 (scripts/clean.mjs 와 같은 이유: Node 24.13 의 rmSync 가 한글 경로에서 비정상 종료)
await rm(join(appDir, 'out'), { recursive: true, force: true })
const out = createWriteStream(join(logDir, 'server.log'), { flags: 'a' })
out.write(`\n===== dev start ${new Date().toISOString()} =====\n`)

// VS Code·Claude Code 터미널에는 ELECTRON_RUN_AS_NODE=1 이 있을 수 있다. 있으면 Electron 이 Node 로 떠서 창이 안 뜬다
const env = { ...cleanEnv(), FORCE_COLOR: '0' }

const bin = join(appDir, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
const child = spawn(process.execPath, [bin, 'dev', ...process.argv.slice(2)], {
  cwd: appDir,
  stdio: ['inherit', 'pipe', 'pipe'],
  env
})
child.stdout.on('data', (d) => { process.stdout.write(d); out.write(d) })
child.stderr.on('data', (d) => { process.stderr.write(d); out.write(d) })
const stop = () => child.kill()
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
child.on('exit', (code) => {
  out.end(`===== dev exit code=${code} ${new Date().toISOString()} =====\n`, () => process.exit(code ?? 0))
})
