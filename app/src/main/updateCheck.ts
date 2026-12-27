import { t } from '../shared/i18n'
import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import { log } from './log'
import { updateErrorText } from './updateError'
import { updateCheckMessage, type UpdateCheck } from '../shared/help'

export async function checkForUpdates(enabled = true): Promise<UpdateCheck> {
  if (!enabled) return { status: 'error', message: t('update:disabled') }
  let result: UpdateCheck
  if (!app.isPackaged) {
    result = { status: 'development' }
  } else {
    const started = performance.now()
    try {
      const checked = await autoUpdater.checkForUpdates()
      // 다운로드와 완료 알림은 기존 update.ts의 autoUpdater 이벤트가 처리한다.
      void checked?.downloadPromise?.catch(() => {})
      result = checked?.isUpdateAvailable
        ? { status: 'downloading', version: checked.updateInfo.version }
        : { status: 'latest', version: app.getVersion() }
    } catch (error) {
      // 상세 오류는 update.ts의 마스킹된 로그에 남기고 화면에는 쉬운 문구를 돌려준다.
      log.error('update-check', `확인 오류 ${Math.round(performance.now() - started)}ms`)
      return { status: 'error', message: updateErrorText(error) }
    }
  }
  log.info('update-check', updateCheckMessage(result))
  return result
}
