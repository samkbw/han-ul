// 한울 알림 창 전용 preload(앱 창의 api는 쓰지 않는다)
import { DISPLAY_LANGUAGE_CHANNEL } from '../shared/channels'
import { contextBridge, ipcRenderer } from 'electron'
import type { ActiveLanguage } from '../shared/i18n/packTypes'
import { NOTICE_CLICK, NOTICE_CLOSE, NOTICE_HEIGHT, NOTICE_ITEMS, NOTICE_READY, NOTICE_THEME, type NoticeItem } from '../shared/notice'

const noticeApi = {
  displayLanguage: (): Promise<ActiveLanguage> => ipcRenderer.invoke(DISPLAY_LANGUAGE_CHANNEL),
  onItems(cb: (items: NoticeItem[], theme: string) => void): void { ipcRenderer.on(NOTICE_ITEMS, (_e, items: NoticeItem[], theme: string) => cb(items, theme)) },
  theme: (): Promise<string> => ipcRenderer.invoke(NOTICE_THEME),
  ready: (): void => ipcRenderer.send(NOTICE_READY),
  height: (value: number): void => ipcRenderer.send(NOTICE_HEIGHT, value),
  click: (id: string): void => ipcRenderer.send(NOTICE_CLICK, id),
  close: (id: string): void => ipcRenderer.send(NOTICE_CLOSE, id)
}
export type NoticeApi = typeof noticeApi
contextBridge.exposeInMainWorld('noticeApi', noticeApi)
