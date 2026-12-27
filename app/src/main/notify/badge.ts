// 안 읽음 배지: 트레이와 작업표시줄용 이미지를 배율별로 준비한다.
import { t } from '../../shared/i18n'
import { BrowserWindow, nativeImage, type NativeImage } from 'electron'
import { badgeCanvasScript } from './badgeCanvas'
import { logOp } from '../log'

/** 배지 글자: 0이면 없음 */
export function badgeText(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return ''
  return count > 9 ? '9+' : String(Math.floor(count))
}

type BadgeImages = { tray: NativeImage; overlay: NativeImage }
const cache = new Map<string, Promise<BadgeImages>>()
const badgeWindows = new WeakSet<BrowserWindow>()

export const isBadgeWindow = (window: BrowserWindow): boolean => badgeWindows.has(window)

export function badgeImages(iconPath: string, text: string): Promise<BadgeImages> {
  const key = `${iconPath}:${text}`
  const cached = cache.get(key)
  if (cached) return cached
  const pending = logOp('notify', `배지 이미지 ${text}`, async () => {
    const icon = nativeImage.createFromPath(iconPath)
    if (icon.isEmpty()) throw new Error(t('main:trayIconError'))
    // 숨은 보조 창에서 로컬 Canvas만 실행한다.
    const window = new BrowserWindow({ show: false, skipTaskbar: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    badgeWindows.add(window)
    try {
      await window.loadURL('data:text/html,<!doctype html><html><body></body></html>')
      const pixels: { scale: number; tray: string; overlay: string }[] = await window.webContents.executeJavaScript(badgeCanvasScript(text, icon.toDataURL()))
      const images = { tray: nativeImage.createEmpty(), overlay: nativeImage.createEmpty() }
      for (const { scale, tray, overlay } of pixels) {
        images.tray.addRepresentation({ scaleFactor: scale, dataURL: tray })
        images.overlay.addRepresentation({ scaleFactor: scale, dataURL: overlay })
      }
      return images
    } finally {
      if (!window.isDestroyed()) window.destroy()
    }
  }).catch(error => {
    cache.delete(key)
    throw error
  })
  cache.set(key, pending)
  return pending
}
