import path from 'node:path'
import type { AccountPrivacy, PrivacyKey } from '../../shared/accountPrivacy'
import type { Account } from '../adapters/types'
import type { CodexAdapter } from '../adapters/codex'
import { logOp } from '../log'
import { backedWrite, editSettingsJson, parseSettingsJson, readSettingsSource } from './permissions'

const claudeKeys: Record<PrivacyKey, readonly string[]> = {
  analytics: ['DISABLE_TELEMETRY'],
  errorReporting: ['DISABLE_ERROR_REPORTING'],
  feedback: ['DISABLE_FEEDBACK_COMMAND', 'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY']
}

function claudePrivacy(text: string): AccountPrivacy {
  const config = parseSettingsJson(text)
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Claude 설정 파일 형식을 확인해 주세요.')
  const { env = {} } = config
  if (!env || typeof env !== 'object' || Array.isArray(env)) throw new Error('Claude 설정의 env 형식을 확인해 주세요.')
  const settings: AccountPrivacy = {}
  for (const key of Object.keys(claudeKeys) as PrivacyKey[]) {
    const flags = claudeKeys[key].map(name => env[name])
    if (flags.some(flag => flag !== undefined && flag !== '0' && flag !== '1')) continue
    const disabled = flags.filter(flag => flag === '1').length
    settings[key] = disabled === 0 ? true : disabled === flags.length ? false : 'mixed'
  }
  return settings
}

export class AccountPrivacySettings {
  constructor(private codex: Pick<CodexAdapter, 'readPrivacy' | 'writePrivacy'>, private userData: string) {}

  async read(account: Account): Promise<AccountPrivacy> {
    try {
      return await logOp('privacy', `read ${account.id}`, () => account.provider === 'claude'
        ? claudePrivacy(readSettingsSource(path.join(account.home, 'settings.json')))
        : this.codex.readPrivacy(account))
    } catch {
      return {}
    }
  }

  async write(account: Account, key: PrivacyKey, enabled: boolean): Promise<void> {
    return logOp('privacy', `write ${account.id} ${key}`, async () => {
      if (!Object.hasOwn(claudeKeys, key) || typeof enabled !== 'boolean') throw new Error('설정을 다시 확인해 주세요.')
      if (account.provider === 'codex') return this.codex.writePrivacy(account, key, enabled)

      const file = path.join(account.home, 'settings.json')
      let text = readSettingsSource(file)
      if (claudePrivacy(text)[key] === undefined) throw new Error('이 설정을 읽을 수 없습니다.')
      for (const name of claudeKeys[key]) text = editSettingsJson(text, ['env', name], enabled ? '0' : '1')
      backedWrite(file, text, this.userData)
    })
  }
}
