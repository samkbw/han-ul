import {
  DISPLAY_LANGUAGE_CHANNEL, BROWSER_EVENT, SUBAGENT_TRANSCRIPT_EVENT, CHAT_TABS_EVENT, OPEN_SCHEDULE_NOTICE_EVENT,
  START_SCHEDULE_EVENT, SCHEDULE_EVENT, ADDONS_EVENT, ADDON_INPUT_EVENT, MESSENGER_EVENT, OPEN_MESSENGER_ROOM_EVENT, ROOM_WINDOWS_EVENT,
  UPDATE_SETTINGS_CHANNEL, UPDATE_STATE_EVENT, UPDATE_STATE_CHANNEL, UPDATE_CHECK_CHANNEL, UPDATE_RESTART_CHANNEL,
  UPDATE_DEFER_CHANNEL, UPDATE_RELEASE_CHANNEL, UPDATE_CLOSE_CHANNEL, TERMINAL_EVENT, GIT_CLONE_EVENT,
  FS_CHANGED_EVENT, GIT_CHANGED_EVENT, CHAT_EVENT, PERMISSION_EVENT, TAB_PERMISSION_EVENT, CONFIRM_EVENT,
  OPEN_CONVERSATION_EVENT, WINDOW_FRAME_EVENT, WINDOW_STATE_EVENT, SETTINGS_CHANGED_EVENT, OPEN_PATHS_EVENT,
  WINDOW_ASSIGNMENT_CHANNEL, WINDOW_RENDERED_CHANNEL
} from '../shared/channels'
import { CODEX_PLUGINS_CHANGED } from '../shared/codexPlugins'
import { CLAUDE_MODS_CHANGED } from '../shared/claudePlugins'
import type { AddonRunEvent, SubagentTranscriptEvent } from '../shared/ipc-types'
import type { ActiveLanguage } from '../shared/i18n/packTypes'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { fontCssVars, type FontSettings } from '../shared/fonts'
import { shouldReduceMotion, type DisplayPrefs, type ReduceMotion } from '../shared/display'
import type { UpdateState } from '../shared/update'
import type { AddonInput } from '../shared/addons'
import type { SettingsChange, WindowState, Api, ConfirmPopup, OpenConversationEvent, FsChangeEvent, GitChangeEvent, IpcResult, TabPermissionState } from '../shared/ipc-types'

let pendingScheduleNotice: string | undefined
let openScheduleNotice: ((key: string) => void) | undefined
ipcRenderer.on(OPEN_SCHEDULE_NOTICE_EVENT, (_event, key: string) => {
  if (openScheduleNotice) openScheduleNotice(key)
  else pendingScheduleNotice = key
})
let pendingStart: [string, string] | undefined
let startSchedule: ((scheduleId: string, date: string) => void) | undefined
ipcRenderer.on(START_SCHEDULE_EVENT, (_event, request: [string, string]) => {
  if (startSchedule) startSchedule(...request)
  else pendingStart = request
})
let pendingMessengerRoom: string | undefined
let openMessengerRoom: ((roomId: string) => void) | undefined
ipcRenderer.on(OPEN_MESSENGER_ROOM_EVENT, (_event, roomId: string) => {
  if (openMessengerRoom) openMessengerRoom(roomId)
  else pendingMessengerRoom = roomId
})
let pendingConversation: OpenConversationEvent | undefined
let openConversation: ((event: OpenConversationEvent) => void) | undefined
ipcRenderer.on(OPEN_CONVERSATION_EVENT, (_event, conversation: OpenConversationEvent) => {
  if (openConversation) openConversation(conversation)
  else pendingConversation = conversation
})

const api: Api = {
  onPrepare: cb => {
    const listener = (_: Electron.IpcRendererEvent, mode: Parameters<typeof cb>[0], token: number) => cb(mode, token)
    ipcRenderer.on('copy.prepare', listener)
    return () => ipcRenderer.removeListener('copy.prepare', listener)
  },
  displayLanguage: (): Promise<ActiveLanguage> => ipcRenderer.invoke(DISPLAY_LANGUAGE_CHANNEL),
  windowAssignment: () => ipcRenderer.invoke(WINDOW_ASSIGNMENT_CHANNEL),
  windowRendered: () => ipcRenderer.invoke(WINDOW_RENDERED_CHANNEL),
  updateSettings: patch => ipcRenderer.invoke(UPDATE_SETTINGS_CHANNEL, patch),
  updateState: popupHost => ipcRenderer.invoke(UPDATE_STATE_CHANNEL, popupHost),
  checkForUpdate: () => ipcRenderer.invoke(UPDATE_CHECK_CHANNEL),
  restartForUpdate: () => ipcRenderer.invoke(UPDATE_RESTART_CHANNEL),
  deferUpdate: () => ipcRenderer.invoke(UPDATE_DEFER_CHANNEL),
  openUpdateRelease: () => ipcRenderer.invoke(UPDATE_RELEASE_CHANNEL),
  closeUpdateWindow: () => ipcRenderer.invoke(UPDATE_CLOSE_CHANNEL),
  onUpdateState(cb) {
    const handler = (_event: Electron.IpcRendererEvent, state: UpdateState) => cb(state)
    ipcRenderer.on(UPDATE_STATE_EVENT, handler)
    return () => { ipcRenderer.removeListener(UPDATE_STATE_EVENT, handler) }
  },
  onMessengerChanged(cb) {
    const h = () => cb()
    ipcRenderer.on(MESSENGER_EVENT, h)
    return () => { ipcRenderer.removeListener(MESSENGER_EVENT, h) }
  },
  onStartSchedule(cb) {
    startSchedule = cb
    if (pendingStart) {
      cb(...pendingStart)
      pendingStart = undefined
    }
    return () => { if (startSchedule === cb) startSchedule = undefined }
  },
  onOpenMessengerRoom(cb) {
    openMessengerRoom = cb
    if (pendingMessengerRoom !== undefined) {
      cb(pendingMessengerRoom)
      pendingMessengerRoom = undefined
    }
    return () => { if (openMessengerRoom === cb) openMessengerRoom = undefined }
  },
  onAddonRun(cb) {
    const h = (_e: Electron.IpcRendererEvent, event: AddonRunEvent) => cb(event)
    ipcRenderer.on(ADDONS_EVENT + ':run', h)
    return () => { ipcRenderer.removeListener(ADDONS_EVENT + ':run', h) }
  },
  onAddonsChanged(cb) {
    const h = () => cb()
    ipcRenderer.on(ADDONS_EVENT, h)
    return () => { ipcRenderer.removeListener(ADDONS_EVENT, h) }
  },
  onAddonInput(cb) {
    const h = (_e: Electron.IpcRendererEvent, input: AddonInput) => cb(input)
    ipcRenderer.on(ADDON_INPUT_EVENT, h)
    return () => { ipcRenderer.removeListener(ADDON_INPUT_EVENT, h) }
  },
  onScheduleChanged(cb) {
    const h = () => cb()
    ipcRenderer.on(SCHEDULE_EVENT, h)
    return () => { ipcRenderer.removeListener(SCHEDULE_EVENT, h) }
  },
  onOpenScheduleNotice(cb) {
    openScheduleNotice = cb
    if (pendingScheduleNotice !== undefined) {
      cb(pendingScheduleNotice)
      pendingScheduleNotice = undefined
    }
    return () => { if (openScheduleNotice === cb) openScheduleNotice = undefined }
  },
  onCodexPluginsChanged(cb) {
    const h = (_e: Electron.IpcRendererEvent, event: Parameters<typeof cb>[0]) => cb(event)
    ipcRenderer.on(CODEX_PLUGINS_CHANGED, h)
    return () => { ipcRenderer.removeListener(CODEX_PLUGINS_CHANGED, h) }
  },
  onClaudeModsChanged(cb) {
    const h = (_e: Electron.IpcRendererEvent, sessionId: string) => cb(sessionId)
    ipcRenderer.on(CLAUDE_MODS_CHANGED, h)
    return () => { ipcRenderer.removeListener(CLAUDE_MODS_CHANGED, h) }
  },
  onBrowser(cb) {
    const h = (_e: Electron.IpcRendererEvent, event: Parameters<typeof cb>[0]) => cb(event)
    ipcRenderer.on(BROWSER_EVENT, h)
    return () => { ipcRenderer.removeListener(BROWSER_EVENT, h) }
  },
  pathForFile: file => webUtils.getPathForFile(file),
  async invoke(channel, ...args) {
    const r = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<never>
    if (!r.ok) throw Object.assign(new Error(r.error), { outsidePath: r.outsidePath })
    return r.data
  },
  onTerminal(cb) {
    const h = (_e: Electron.IpcRendererEvent, value: Parameters<typeof cb>[0]): void => cb(value)
    ipcRenderer.on(TERMINAL_EVENT, h)
    return () => { ipcRenderer.removeListener(TERMINAL_EVENT, h) }
  },
  onGitClone(cb) {
    const h = (_e: Electron.IpcRendererEvent, value: Parameters<typeof cb>[0]): void => cb(value)
    ipcRenderer.on(GIT_CLONE_EVENT, h)
    return () => { ipcRenderer.removeListener(GIT_CLONE_EVENT, h) }
  },
  onChatEvent(cb) {
    const h = (_e: Electron.IpcRendererEvent, value: Parameters<typeof cb>[0]): void => cb(value)
    ipcRenderer.on(CHAT_EVENT, h)
    return () => { ipcRenderer.removeListener(CHAT_EVENT, h) }
  },
  onSubagentTranscript(cb) {
    const h = (_e: Electron.IpcRendererEvent, event: SubagentTranscriptEvent) => cb(event)
    ipcRenderer.on(SUBAGENT_TRANSCRIPT_EVENT, h)
    return () => ipcRenderer.removeListener(SUBAGENT_TRANSCRIPT_EVENT, h)
  },
  onOpenConversation(cb) {
    openConversation = cb
    if (pendingConversation) {
      cb(pendingConversation)
      pendingConversation = undefined
    }
    return () => { if (openConversation === cb) openConversation = undefined }
  },
  onChatTabs(cb) {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof cb>[0]) => cb(state)
    ipcRenderer.on(CHAT_TABS_EVENT, listener)
    return () => { ipcRenderer.removeListener(CHAT_TABS_EVENT, listener) }
  },
  onPermission(cb) {
    const h = (_e: Electron.IpcRendererEvent, value: Parameters<typeof cb>[0]): void => cb(value)
    ipcRenderer.on(PERMISSION_EVENT, h)
    return () => { ipcRenderer.removeListener(PERMISSION_EVENT, h) }
  },
  onTabPermission(cb) {
    const h = (_e: unknown, state: TabPermissionState) => cb(state)
    ipcRenderer.on(TAB_PERMISSION_EVENT, h)
    return () => { ipcRenderer.removeListener(TAB_PERMISSION_EVENT, h) }
  },
  onWindowState(cb) {
    const h = (_e: unknown, state: WindowState) => cb(state)
    ipcRenderer.on(WINDOW_STATE_EVENT, h)
    return () => { ipcRenderer.removeListener(WINDOW_STATE_EVENT, h) }
  },
  onRoomWindows(cb) {
    const h = (_e: unknown, roomIds: string[]) => cb(roomIds)
    ipcRenderer.on(ROOM_WINDOWS_EVENT, h)
    return () => { ipcRenderer.removeListener(ROOM_WINDOWS_EVENT, h) }
  },
  onOpenPaths(cb) {
    const h = () => cb()
    ipcRenderer.on(OPEN_PATHS_EVENT, h)
    return () => { ipcRenderer.removeListener(OPEN_PATHS_EVENT, h) }
  },
  onSettingsChanged(cb) {
    const h = (_e: unknown, change: SettingsChange) => cb(change)
    ipcRenderer.on(SETTINGS_CHANGED_EVENT, h)
    return () => { ipcRenderer.removeListener(SETTINGS_CHANGED_EVENT, h) }
  },
  onWindowFrame(cb) {
    const h = (_e: Electron.IpcRendererEvent, maximized: boolean): void => cb(maximized)
    ipcRenderer.on(WINDOW_FRAME_EVENT, h)
    return () => { ipcRenderer.removeListener(WINDOW_FRAME_EVENT, h) }
  },
  onConfirmRequest(cb) {
    const h = (_e: Electron.IpcRendererEvent, request: ConfirmPopup): void => cb(request)
    ipcRenderer.on(CONFIRM_EVENT, h)
    return () => { ipcRenderer.removeListener(CONFIRM_EVENT, h) }
  },
  onGitChanged(cb) {
    const h = (_e: Electron.IpcRendererEvent, ev: GitChangeEvent): void => cb(ev)
    ipcRenderer.on(GIT_CHANGED_EVENT, h)
    return () => { ipcRenderer.removeListener(GIT_CHANGED_EVENT, h) }
  },
  onFsChanged(cb) {
    const h = (_e: Electron.IpcRendererEvent, ev: FsChangeEvent): void => cb(ev)
    ipcRenderer.on(FS_CHANGED_EVENT, h)
    return () => {
      ipcRenderer.removeListener(FS_CHANGED_EVENT, h)
    }
  }
}

contextBridge.exposeInMainWorld('api', api)

// 글꼴·간격·움직임 설정을 모든 창의 <html>에 적용한다. 다른 창에서 바꾸면 settings.changed로 다시 읽는다
// 이 tsconfig에는 DOM 형식이 없어 쓰는 부분만 적는다
interface MotionQuery { matches: boolean; addEventListener(type: 'change', listener: () => void): void }
const page = globalThis as unknown as {
  document: { documentElement: { dataset: Record<string, string | undefined>; style: { setProperty(name: string, value: string): void; removeProperty(name: string): void } } }
  addEventListener(type: 'DOMContentLoaded', listener: () => void): void
  matchMedia(query: string): MotionQuery
}
async function applyFonts(): Promise<void> {
  const started = performance.now()
  try {
    const fonts = await api.invoke('settings.fonts') as FontSettings
    const root = page.document.documentElement
    for (const [name, value] of Object.entries(fontCssVars(fonts))) {
      if (value) root.style.setProperty(name, value)
      else root.style.removeProperty(name)
    }
    console.info(`[글꼴] 적용 화면=${fonts.ui ?? '기본'} 코드=${fonts.mono ?? '기본'} 채팅=${fonts.chatSize ?? '기본'} 코드 크기=${fonts.codeSize ?? '기본'} ${Math.round(performance.now() - started)}ms`)
  } catch (e) { console.error(`[글꼴] 적용 오류: ${e instanceof Error ? e.message : String(e)}`) }
}
let reduceMotionSetting: ReduceMotion = 'auto'
let motionQuery: MotionQuery | undefined
const applyMotion = (): void => {
  const reduce = shouldReduceMotion(reduceMotionSetting, motionQuery?.matches ?? false)
  page.document.documentElement.dataset.motion = reduce ? 'reduce' : 'full'
  console.info(`[화면] 움직임 줄이기 설정=${reduceMotionSetting} Windows=${motionQuery?.matches ?? false} → ${reduce ? '줄임' : '보통'}`)
}
async function applyDisplay(): Promise<void> {
  const started = performance.now()
  try {
    const display = await api.invoke('settings.display') as DisplayPrefs
    page.document.documentElement.dataset.density = display.density
    reduceMotionSetting = display.reduceMotion
    applyMotion()
    console.info(`[화면] 간격=${display.density} 적용 ${Math.round(performance.now() - started)}ms`)
  } catch (e) { console.error(`[화면] 간격·움직임 적용 오류: ${e instanceof Error ? e.message : String(e)}`) }
}
page.addEventListener('DOMContentLoaded', () => {
  // Windows '애니메이션 효과' 설정(prefers-reduced-motion)이 바뀌면 바로 따른다(설정이 auto일 때)
  motionQuery = page.matchMedia('(prefers-reduced-motion: reduce)')
  motionQuery.addEventListener('change', applyMotion)
  void applyFonts()
  void applyDisplay()
})
ipcRenderer.on(SETTINGS_CHANGED_EVENT, (_e, change: SettingsChange) => {
  if (change === 'fonts') void applyFonts()
  if (change === 'display') void applyDisplay()
})
