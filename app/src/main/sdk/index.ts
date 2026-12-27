import { t } from '../../shared/i18n'
import type { BrowserWindow } from 'electron'
import { existingSdk, sdkLocation, sdkVersion } from './location'
import { installSdk } from './install'
import { log } from '../log'

/** 공유 요청 하나로 동시에 열린 대화에도 설치 동의를 한 번만 받는다. 취소·실패로 끝난 요청은 비워 다음 요청 때 다시 묻는다. */
export function sdkRequest(existing: () => string | undefined, confirm: () => Promise<boolean>, install: () => Promise<string>, retry: (error: unknown) => Promise<boolean>) {
  let pending: Promise<string> | undefined
  return (): Promise<string> => {
    const entry = existing()
    if (entry) return Promise.resolve(entry)
    if (pending) return pending
    const request = (async () => {
      if (!await confirm()) throw new Error(t('main:sdkCancelled'))
      for (;;) {
        try { return await install() }
        catch (error) { if (!await retry(error)) throw error }
      }
    })()
    pending = request
    request.catch(() => { if (pending === request) pending = undefined })
    return request
  }
}

/** 대화상자 부모: 요청한 한울 창(없으면 주 창). ipc.ts가 등록한다 */
let parentWindow: () => BrowserWindow | null | undefined = () => undefined
export function setSdkDialogParent(provider: () => BrowserWindow | null | undefined): void { parentWindow = provider }

async function ask(options: Electron.MessageBoxOptions): Promise<number> {
  const { dialog } = require('electron') as typeof import('electron')
  const parent = parentWindow()
  const result = parent && !parent.isDestroyed() ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
  return result.response
}

export const ensureSdk = sdkRequest(existingSdk, async () => {
  log.info('sdk', `install consent requested version=${sdkVersion}`)
  const ok = await ask({ type: 'question', title: t('main:sdkTitle'),
    message: t('main:sdkMessage'),
    buttons: [t('main:install'), t('common:cancel')], defaultId: 0, cancelId: 1 }) === 0
  log.info('sdk', `install consent ${ok ? 'accepted' : 'cancelled'}`)
  return ok
}, async () => {
  const start = Date.now()
  log.info('sdk', `install start version=${sdkVersion}`)
  try { const entry = await installSdk(sdkLocation().root); log.info('sdk', `install done ${Date.now() - start}ms`); return entry }
  catch (error) { log.error('sdk', `install failed ${Date.now() - start}ms: ${String(error)}`); throw error }
}, async error => await ask({ type: 'error', title: t('main:sdkErrorTitle'),
  message: t('main:sdkFailed'), detail: String(error),
  buttons: [t('main:reinstall'), t('common:cancel')], defaultId: 0, cancelId: 1 }) === 0)

/** 설정 화면 상태: 설치됨 여부와 한울이 쓰는 공식 SDK 버전 */
export function sdkStatus(): { installed: boolean; version: string } {
  return { installed: !!existingSdk(), version: sdkVersion }
}
