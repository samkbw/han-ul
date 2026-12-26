// 트레이 아이콘 = 미니의 창구: 누르면 미니 창 보이기/숨기기. 메뉴는 미니 창 열기·본창 열기·설정·한울 끄기
import { Menu, Tray, nativeImage } from 'electron'
import { log } from './log'

export type TrayActions = { toggle(): void; mini(): void; main(): void; settings(): void; quit(): void }

export function createTray(iconPath: string, actions: TrayActions): Tray {
  const tray = new Tray(nativeImage.createFromPath(iconPath))
  tray.setToolTip('한울')
  const run = (label: string, fn: () => void) => () => { log.info('tray', label); try { fn() } catch (e) { log.error('tray', `${label}: ${String(e)}`) } }
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '한울 미니 열기', click: run('mini', actions.mini) },
    { label: '한울 열기', click: run('main', actions.main) },
    { label: '설정', click: run('settings', actions.settings) },
    { type: 'separator' },
    { label: '한울 종료', click: run('quit', actions.quit) }
  ]))
  tray.on('click', run('toggle', actions.toggle))
  log.info('tray', 'created')
  return tray
}
