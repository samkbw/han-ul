import { t } from '../shared/i18n'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { CliUpdateResult } from '../shared/ipc-types'
import type { Provider } from './adapters/types'
import { errMsg, logOp } from './log'
import { resolveCli } from './spawnThreads/resolve'

export function cliAutoUpdateDisabled(
  provider: Provider, env = process.env, readConfig = () => readFileSync(join(homedir(), '.claude.json'), 'utf8')
): boolean {
  if (provider !== 'claude') return false
  if (/^(1|true|yes|on)$/i.test(env.DISABLE_AUTOUPDATER?.trim() ?? '')) return true
  try { return JSON.parse(readConfig())?.autoUpdates === false } catch { return false }
}

function summarize(message: string): string {
  return message.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\s+/g, ' ').trim().slice(0, 400)
}

type RunCli = (provider: Provider, flag: 'update' | '--version') => Promise<string>

const runCli: RunCli = (provider, flag) => {
  const { executable, args, env } = resolveCli(provider, [flag], process.env)
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, { env, windowsHide: true, timeout: flag === 'update' ? 300_000 : 30_000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(summarize(stderr || stdout) || (error.killed ? t('main:cliTimeout') : t('main:cliFailed', { code: error.code ?? error.signal ?? t('ai:unknown') }))))
      else resolve(summarize(stdout || stderr))
    })
    child.stdin?.end()
  })
}

// `claude update`는 스스로 최신인지 확인하지만 `codex update`는 확인 없이 다시 설치하므로, Codex가 쓰는 npm 등록소에서 먼저 확인한다.
const latestCodex = async (): Promise<string> => {
  const response = await fetch('https://registry.npmjs.org/@openai/codex/latest')
  if (!response.ok) throw new Error(t('main:codexLatestFailed', { status: response.status }))
  return String((await response.json() as { version?: unknown }).version ?? '')
}

const updating = new Set<Provider>()

export async function updateCli(provider: Provider, run = runCli, disabled = cliAutoUpdateDisabled, latest = latestCodex): Promise<CliUpdateResult> {
  if (disabled(provider)) return { status: 'disabled' }
  if (updating.has(provider)) return { status: 'error', message: t('main:cliUpdating') }
  updating.add(provider)
  try {
    return await logOp('cliUpdate', provider, async () => {
      const before = await run(provider, '--version')
      if (provider === 'codex' && before.split(/\s+/).includes(await latest())) return { status: 'latest', version: before }
      await run(provider, 'update')
      const version = await run(provider, '--version')
      if (!version) throw new Error(t('main:cliVersionFailed'))
      if (provider === 'codex' && version === before) {
        return { status: 'error', message: t('main:codexUnchanged') }
      }
      return { status: version === before ? 'latest' : 'done', version }
    })
  } catch (error) {
    return { status: 'error', message: summarize(errMsg(error)) }
  } finally {
    updating.delete(provider)
  }
}
