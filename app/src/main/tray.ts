// 트레이 아이콘 = 미니의 창구: 누르면 미니 창 보이기/숨기기. 메뉴는 미니 창 열기·본창 열기·설정·한울 끄기
import { t } from '../shared/i18n'
import { app, Menu, Tray, nativeImage, nativeTheme } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { log } from './log'

export type TrayActions = { toggle(): void; mini(): void; main(): void; settings(): void; quit(): void }

function menuIcon(name: Exclude<keyof TrayActions, 'toggle'>) {
  const folder = app.isPackaged ? process.resourcesPath : join(__dirname, '../../resources')
  const theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
  const image = nativeImage.createEmpty()
  for (const size of [16, 20, 24, 28, 32]) {
    const buffer = readFileSync(join(folder, 'tray', `${name}-${theme}-${size}.png`))
    image.addRepresentation({ scaleFactor: size / 16, buffer })
  }
  return image
}

export function createTray(iconPath: string, actions: TrayActions): Tray {
  const tray = new Tray(nativeImage.createFromPath(iconPath))
  tray.setToolTip(t('common:appName'))
  const run = (label: string, fn: () => void) => () => { log.info('tray', label); try { fn() } catch (e) { log.error('tray', `${label}: ${String(e)}`) } }
  const setMenu = () => tray.setContextMenu(Menu.buildFromTemplate([
    { label: t('main:openMini'), icon: menuIcon('mini'), click: run('mini', actions.mini) },
    { label: t('main:openApp'), icon: menuIcon('main'), click: run('main', actions.main) },
    { label: t('common:settings'), icon: menuIcon('settings'), click: run('settings', actions.settings) },
    { type: 'separator' },
    { label: t('main:quit'), icon: menuIcon('quit'), click: run('quit', actions.quit) }
  ]))
  setMenu()
  nativeTheme.on('updated', setMenu)
  app.once('will-quit', () => nativeTheme.off('updated', setMenu))
  tray.on('click', run('toggle', actions.toggle))
  log.info('tray', 'created')
  return tray
}
