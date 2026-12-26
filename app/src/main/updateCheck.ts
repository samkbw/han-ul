import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import { errMsg, log } from './log'
import { updateCheckMessage, type UpdateCheck } from '../shared/help'

export async function checkForUpdates(enabled = true): Promise<UpdateCheck> {
  if (!enabled) return { status: 'error', message: '업데이트 확인이 꺼져 있습니다.' }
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
      // 상세 오류는 update.ts의 마스킹된 로그에 남기고 원문은 요청한 화면에 돌려준다.
      log.error('update-check', `확인 오류 ${Math.round(performance.now() - started)}ms`)
      return { status: 'error', message: errMsg(error) }
    }
  }
  log.info('update-check', updateCheckMessage(result))
  return result
}
