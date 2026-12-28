// 애드온 스크립트 실행. 명령을 글로 이어 붙이지 않고 인자 배열로 띄우며, 입력은 JSON 한 줄(표준 입력), 결과는 표준 출력이다.
import path from 'node:path'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { AddonRunResult } from '../../shared/addons'
import { t } from '../../shared/i18n'
import { killChild, spawnCli, type SpawnCli } from '../adapters/process'
import { logOp } from '../log'
import { addonFile } from './files'

const OUTPUT_LIMIT = 5 * 1024 * 1024
/** 파일 위치는 환경 변수로만 넘긴다. 한글이 깨지지 않게 입출력을 UTF-8로 맞춘다 */
const POWERSHELL = '$utf8 = New-Object System.Text.UTF8Encoding $false; [Console]::InputEncoding = $utf8; [Console]::OutputEncoding = $utf8; $OutputEncoding = $utf8; ' +
  '[Console]::In.ReadToEnd() | & $env:HANUL_ADDON_SCRIPT; exit $LASTEXITCODE'

export function scriptCommand(file: string): { bin: string; args: string[]; env: NodeJS.ProcessEnv } {
  switch (path.extname(file).toLowerCase()) {
    case '.js': case '.cjs': case '.mjs': return { bin: process.execPath, args: [file], env: { ELECTRON_RUN_AS_NODE: '1' } }
    case '.ps1': return { bin: 'powershell', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-Command', POWERSHELL], env: { HANUL_ADDON_SCRIPT: file } }
    case '.py': return { bin: 'python', args: [file], env: { PYTHONUTF8: '1' } }
    default: throw new Error(t('main:addonInvalid', { field: 'script' }))
  }
}

export class AddonScripts {
  private readonly running = new Map<string, Set<{ child: ChildProcessWithoutNullStreams; stopped: boolean }>>()
  constructor(private spawn: SpawnCli = spawnCli) {}

  run(id: string, root: string, script: string, input: unknown, onStart?: () => void): Promise<AddonRunResult> {
    return logOp('addons', `스크립트 ${id} ${script}`, () => new Promise<AddonRunResult>((resolve, reject) => {
      const { bin, args, env } = scriptCommand(addonFile(root, script))
      const child = this.spawn(bin, args, undefined, root, env)
      if (onStart) child.once('spawn', onStart)
      const run = { child, stopped: false }
      const runs = this.running.get(id) ?? new Set()
      this.running.set(id, runs.add(run))
      const output: Buffer[] = [], errors: Buffer[] = []
      let bytes = 0, tooLarge = false
      const collect = (into: Buffer[]) => (data: Buffer) => {
        bytes += data.length
        if (bytes <= OUTPUT_LIMIT) into.push(data)
        else if (!tooLarge) { tooLarge = true; void killChild(child) }
      }
      child.stdout.on('data', collect(output))
      child.stderr.on('data', collect(errors))
      const done = () => { runs.delete(run); if (!runs.size) this.running.delete(id) }
      child.once('error', (e: NodeJS.ErrnoException) => {
        done()
        reject(e.code === 'ENOENT' ? new Error(t('main:addonProgramMissing', { program: bin })) : e)
      })
      child.once('close', (exitCode: number | null) => {
        done()
        if (tooLarge) return reject(new Error(t('main:addonOutputTooLarge')))
        resolve({ output: Buffer.concat(output).toString('utf8'), error: Buffer.concat(errors).toString('utf8'), exitCode, stopped: run.stopped })
      })
      child.stdin.end(`${JSON.stringify(input ?? null)}\n`)
    }))
  }

  async stop(id: string): Promise<void> {
    await Promise.all([...this.running.get(id) ?? []].map(run => { run.stopped = true; return killChild(run.child) }))
  }
}
