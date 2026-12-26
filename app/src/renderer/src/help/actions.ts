import type { GithubPage } from '@shared/help'
import { api, errText } from '../api'

export async function checkUpdates(): Promise<void> {
  try {
    await api.checkForUpdate()
  } catch (error) {
    console.error('[업데이트] 확인 창 열기 실패', errText(error))
  }
}

export async function openGithub(page: GithubPage): Promise<void> {
  try {
    await api.invoke('help.openGithub', page)
  } catch (error) {
    window.alert(errText(error))
  }
}

export async function openLogs(): Promise<void> {
  try {
    await api.invoke('help.openLogs')
  } catch (error) {
    window.alert(errText(error))
  }
}
