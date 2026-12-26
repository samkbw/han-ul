import path from 'node:path'
import type { Account } from '../adapters/types'
import { logOpSync } from '../log'
import { backedWrite, editSettingsJson, readSettingsSource } from './permissions'

/**
 * 고른 모델을 계정의 원래 설정 파일에 저장한다. 'default'는 값을 지운다.
 * 공식 대조(2026-12-24): VS Code Claude 2.1.337 extension.js setModel → writeUserSettingsAndPush도 settings.json의 model에 쓴다.
 * 공식 제어 요청 update_settings는 model을 받지 않는다(Claude Code 2.1.358 확인).
 */
export function saveClaudeModel(account: Account, model: string, userData: string): void {
  logOpSync('claude', `save model ${account.id} ${model}`, () => {
    const file = path.join(account.home, 'settings.json')
    backedWrite(file, editSettingsJson(readSettingsSource(file), ['model'], model === 'default' ? undefined : model), userData)
  })
}
