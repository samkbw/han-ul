import { localDay } from '../shared/scheduleDate'
import { t } from '../shared/i18n'
import { BROWSER_EVENT, type BrowserEvent } from '../shared/ipc-types'
import { hanulInfo, openLogs, openGithub } from './help'
import { readHanulLicense, readOpenSourceLicenses, openElectronLicense } from './licenses'
import { checkForUpdates } from './updateCheck'
import { readUpdateSettings } from './update'
import { readShortcutKeys, saveShortcutKeys } from './store/shortcuts'
import { CodexPlugins } from './codexPlugins'
import { CODEX_PLUGINS_CHANGED } from '../shared/codexPlugins'
import { CLAUDE_MODS_CHANGED } from '../shared/claudePlugins'
import { ClaudePlugins } from './claudePlugins'
import { McpSettings } from './mcpSettings'
import { BrowserTabs } from './browser'
import { protocolOf, openOutside, webUrl } from './browser/url'
import { targetUrl } from '../shared/browserUrl'
import { browserFile } from './browser/browserFile'
import { Bookmarks } from './browser/bookmarks'
import { SiteAccess } from './browser/siteAccess'
import { AiBrowser } from './browser/aiBrowser'
import { UnsupportedPreviewError, openProjectResult, preparePreviewFile } from './browser/openResult'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BROWSER_PARTITION } from './browser'
import { fetchIcon } from './browser/favicon'
import { net, session as browserSession } from 'electron'
import { isInside, realAbsolute, resolveInside, toRel } from './projects/paths'
import { gitStatus } from './fs/gitStatus'
import { realFs } from './fs/realFs'
import { gitFileDiff, gitOperate, gitRepoStatus, gitRepositories } from './fs/gitOps'
import { worktreeDiffRequest } from './git/worktreeDiffRequest'
import { repoLineCounts, worktreeDiffSummary } from './projects/worktreeSummary'
import { readWorkspace, saveWorkspace } from './store/workspaceTabs'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import type { Account, Provider } from './adapters/types'
import { accountForHome, sessionService } from './transcript/sessions'
import { watchCodexSubagentTranscript, watchSubagentTranscript } from './transcript/subagent'
import { parseCodexTurns } from './transcript'
import { SUBAGENT_TRANSCRIPT_EVENT } from '../shared/ipc-types'
// 화면 ↔ 본체 채널 등록. 모든 채널은 IpcResult 로 감싸 돌려준다 (오류 문구를 그대로 화면에 전달).
import { nativeImage, app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { checkLimits, fileAttachment, pasteBytes } from './attachments'
import { readAttachmentImage } from './attachments/preview'
import { readFileSync } from 'node:fs'
import { WindowRoles, controlWindow } from './window'
import type { WindowRegistry } from './windowRegistry'
import { ChatTabs, type SavedChatTabs } from './chatTabs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { openDesktopApp } from './desktopApp'
import { GitClones, openExternalFile } from './projects/git'
import { GIT_CLONE_EVENT } from '../shared/ipc-types'
import { combineWorkActivity, workActivityLabel, type ChatEvent } from '../shared/ipc-types'
import { existsSync, lstatSync, realpathSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  FS_CHANGED_EVENT, GIT_CHANGED_EVENT,
  CHAT_EVENT, PERMISSION_EVENT, OPEN_CONVERSATION_EVENT,
  type IpcChannel, type IpcChannels, type IpcResult
} from '../shared/ipc-types'
import { WorkingCopies } from './store/workingCopies'
import { editorSessions } from './window'
import { errMsg, log, logOp } from './log'
import { activeLanguage } from '../shared/i18n'
import { languagePackDir } from './i18n'
import { createLanguagePacks } from './languagePacks'
import { DISPLAY_LANGUAGE_CHANNEL } from '../shared/ipc-types'
import { createMainConfirm } from './confirm'
import { events } from './events'
import { listDir, readEditorChunk, readText, writeText } from './projects/files'
import { searchMentions } from './projects/mentions'
import { createEntry, renameEntry, copyEntry, trashEntry } from './projects/operations'
import { stopWatch, watchProject } from './projects/watcher'
import type { DB } from './store/db'
import { Conversations, defaultAccount } from './conversation'
import { PermissionQueue } from './permission'
import { TabPermissionRouting } from './permission/tabRouting'
import { PathEscapeError, resolveFile } from './projects/paths'
import { addProject, getProject, listProjects, removeProject, relocateProject, touchProject } from './store/projects'
import { Accounts } from './accounts'
import { cliAutoUpdateDisabled, updateCli } from './cliUpdate'
import { ClaudeAdapter } from './adapters/claude'
import { CodexAdapter } from './adapters/codex'
import { CodexConnections } from './adapters/codexConnections'
import { Rules } from './rules'
import { applyEdits, reviewUsageRules, rulesFingerprint, unresolvedConflicts, type UsageReview } from './rules/usageReview'
import { formatWorkerRules, readWorkerRules, resetWorkerRules, saveWorkerRules } from './orchestra/workerRules'
import { draftWorkerRules } from './rules/workerDraft'
import { applyUsage, readDefaultUsage, usageBody, withoutUsage } from './rules/usageSection'
import { readPermissions, savePermissions } from './accounts/permissions'
import { AccountPrivacySettings } from './accounts/privacy'
import { formatSize } from '../shared/presentation'
import { getNotificationsEnabled, setNotificationsEnabled, showSandboxNotice, getPaneWidths, setPaneWidths } from './store/settings'
import { Commands } from './commands/service'
import { startNotifier } from './notify/electron'
import { ResultFiles } from './results'
import { presentationFiles } from '../shared/sentFiles'
import { copyFile } from 'node:fs/promises'
import { cleanupPreview, cleanupSessions } from './store/cleanup'
import { ensureHomeWorkspace, ensureWorkspace, lastConversation, lastLead, lastProject, saveLastConversation, saveLastLead, saveLastProject, setWorkspace } from './store/workspace'
import { isMultiProject } from './projects/detect'
import { Terminals } from './terminal'
import { TerminalService } from './terminal/service'
import { TERMINAL_EVENT } from '../shared/ipc-types'
import { normalizeFonts, FONTS_SETTING_KEY } from '../shared/fonts'
import { createDisplay } from './display'
import { takeOpenPaths } from './openPaths'
import { getTerminalLayout, setTerminalLayout, readSetting, saveSetting } from './store/settings'
import { ProjectTasks } from './projects/tasks'
import { SETTINGS_CHANGED_EVENT, WINDOW_STATE_EVENT, type SettingsChange, type WindowState } from '../shared/ipc-types'
import { clearPluginDirs } from './adapters/mcpArgs'
import { applyLoginItem } from './loginItem'
import { takeRestartMessage } from './restartMessage'

export function ipcDescription(channel: string, args: unknown[]) {
  const ids = args.filter(value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value))
  return `${channel}(${ids.join(', ')})`
}

// 확인 창 등 사용자 응답을 기다리는 IPC는 종료 대기에 포함하지 않는다.
export class TranscriptReads {
  closing = false
  private pending = new Set<Promise<unknown>>()

  async read<T>(start: () => Promise<T>): Promise<T> {
    if (this.closing) throw new Error(t('main:exiting'))
    const job = start()
    this.pending.add(job)
    try { return await job } finally { this.pending.delete(job) }
  }

  async close() {
    this.closing = true
    await Promise.allSettled(this.pending)
  }
}

type Handlers = {
  [C in IpcChannel]: (
    ...args: Parameters<IpcChannels[C]>
  ) => ReturnType<IpcChannels[C]> | Promise<ReturnType<IpcChannels[C]>>
}

const sessionPickerSubscriptions = new WeakSet<object>()

/** 자주 불리는 채널은 오류만 남기고, 나머지는 시작·완료·소요시간을 남긴다 */
const QUIET: IpcChannel[] = ['fs.tree', 'fs.mentions', 'fs.readEditor', 'projects.list', 'conversations.list', 'terminal.write', 'terminal.resize', 'cli.state', 'editor.files', 'rules.reviewUsage', 'git.repositories', 'chat.backgroundOutput',
  'copy.state', 'copy.list', 'copy.begin', 'copy.append', 'copy.commit', 'copy.remove', 'copy.read']

/** 부른 창(IPC 처리 중) — 대화 상자의 부모·터미널·브라우저 탭·프로젝트 선택이 이 창을 쓴다 */
const callers = new AsyncLocalStorage<BrowserWindow | undefined>()

import { ScheduleHolidays } from './schedule/holidays'
import { readSchedulePanel, scheduleDetail, searchScheduleRecords } from './schedule/panelView'
import { noticeTitle, SCHEDULE_EVENT, type ScheduleNotice } from '../shared/schedule'
import { summaryAlertRows } from './schedule/summaryAlerts'
import { ScheduleRepository, type OccurrenceState } from './schedule/repository'
import { ScheduleScheduler } from './schedule/scheduler'
import { ScheduleSuggestions } from './messenger/suggestions'
import { ruleReviewTurn } from './rules/reviewTurn'
import { MessengerRooms } from './messenger/rooms'
import { recordScheduleAlerts } from './messenger/scheduleAlerts'
import { MESSENGER_EVENT } from '../shared/messenger'
import { badgeText } from './notify/badge'
import { buildScheduleView } from './schedule/view'
import { checkScheduleOverlaps } from './schedule/overlaps'
import { ADDON_CALL_CHANNEL, ADDONS_EVENT } from '../shared/channels'
import { Addons } from './addons'
import { AddonMcp } from './addons/mcp'
import { AddonPages, addonPreload } from './addons/pages'
import { AddonRepository } from './addons/repository'
import { readOldFavorites } from './addons/oldFavorites'
import { ensureSdk, sdkStatus, setSdkDialogParent } from './sdk'

/** 창 열기(index.ts): 새 본창, 본창·미니 창을 앞으로(없으면 새로), 설정 창, 메신저 방 창 */
export interface WindowOpener { newMain(): void; openMain(): Promise<void>; openMini(): Promise<void>; openSettings(target?: Parameters<IpcChannels['team.mode']>[0]): void; openRoom(roomId: string): void; roomWindows(): string[]
  openScheduleDetail(id: string, date: string): void
  /** 평소 끄기와 같은 정리를 거쳐 한울을 다시 시작 */ restart(): void
  settingsTeamTarget?(): Parameters<IpcChannels['team.mode']>[0] | undefined
  settingsWindow?(): BrowserWindow | undefined
  /** 안 읽음 합이 바뀜(트레이·작업표시줄 배지) */ unreadChanged(total: number): void
  /** 알림에서 대화를 열 본창(없으면 만든다) */ mainForNotice(): BrowserWindow
  startSchedule(id: string, date: string, roomId?: string): void
  /** 메신저 방을 연다: 방 창이 있으면 그 창, 없으면 미니 창 */ openMessengerRoom(roomId: string): void
  /** 미리 만들어 둔 창(예비 창): 창 목록에는 없지만 설정 변경(테마·글꼴·배율 등)은 받는다 */ spareWindows(): BrowserWindow[] }

const reads = new TranscriptReads()

export function registerLanguageIpc(): void {
  ipcMain.handle(DISPLAY_LANGUAGE_CHANNEL, () => activeLanguage())
}

export function registerIpc(db: DB, registry: WindowRegistry<BrowserWindow>, windows: WindowRoles, opener: WindowOpener,
  notifySchedule: (notices: ScheduleNotice[], rooms: Map<string, string>, seen: (roomId: string) => boolean) => void) {
  /** 창 설정이 바뀌면 열린 창마다 그 창 상태를, 앱 설정이 바뀌면 모든 창에 알린다(설정 창에서 바꿔도 다른 창이 따라감) */
  const windowStateChanged = (state: WindowState): WindowState => {
    for (const w of registry.all()) if (!w.isDestroyed()) w.webContents.send(WINDOW_STATE_EVENT, windows.forDisplay(windows.state(w)))
    return windows.forDisplay(state)
  }
  const settingsChanged = (change: SettingsChange): void => { log.info('window', `settings changed ${change}`); registry.send([...registry.all(), ...opener.spareWindows()], SETTINGS_CHANGED_EVENT, change) }
  const display = createDisplay(db, () => [...registry.all(), ...opener.spareWindows()], settingsChanged)
  const caller = (): BrowserWindow | undefined => { const w = callers.getStore(); return w && !w.isDestroyed() ? w : undefined }
  /** 부른 창, 없으면 포커스된(마지막 포커스) 창 */
  const getWindow = (): BrowserWindow | null => caller() ?? registry.focusedOrLast() ?? null
  setSdkDialogParent(getWindow)
  const confirm = createMainConfirm(getWindow)
  const jsonFilter = [{ name: 'JSON', extensions: ['json'] }]
  const languagePacks = createLanguagePacks({
    db, dir: languagePackDir(), preferred: () => app.getPreferredSystemLanguages(), confirm: confirm.ask, changed: () => settingsChanged('language'),
    openFile: async () => {
      const win = getWindow()
      const opts: Electron.OpenDialogOptions = { title: t('settings:addPack'), properties: ['openFile'], filters: jsonFilter }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      return r.canceled ? null : r.filePaths[0] ?? null
    },
    saveFile: async defaultPath => {
      const win = getWindow()
      const opts: Electron.SaveDialogOptions = { title: t('settings:createPack'), defaultPath, filters: jsonFilter }
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      return r.canceled || !r.filePath ? null : r.filePath
    }
  })
  let shortcutKeys = readShortcutKeys(db)
  const addonPages = new AddonPages(addonPreload(__dirname))
  const browsers = new BrowserTabs(getWindow, () => shortcutKeys, addonPages, async (host, message) =>
    await confirm.choose(BrowserWindow.fromWebContents(host), {
      title: t('main:browserPermission'), message, confirmLabel: t('main:allowOnce'), cancelLabel: t('main:deny'), defaultFocus: 'cancel'
    }) !== 'deny')
  const chatTabs = new ChatTabs(registry, {
    read: projectId => {
      const stored = readSetting(db, `chat.tabs.${projectId}`)
      if (stored) return JSON.parse(stored) as SavedChatTabs
    },
    write: (projectId, state) => db.transaction(() => {
      saveSetting(db, `chat.tabs.${projectId}`, JSON.stringify(state))
      const session = state.tabs.find(tab => tab.id === state.selectedTabId)?.session
      saveLastConversation(db, projectId, session?.leadAccountId && session.provider
        ? { id: session.id, accountId: session.leadAccountId, provider: session.provider } : null)
    })(),
    find: (projectId, session) => session.leadAccountId && session.provider
      ? conversations.findTabConversation(projectId, session.id, session.leadAccountId, session.provider)
      : Promise.resolve(null),
    last: async projectId => handlers['conversations.last'](projectId)
  }, (win, value) => tabPermissions.flashUnread(win, value), win => tabPermissions.send(win))
  const outsidePreviews = new WeakMap<BrowserWindow, { projectId: string; paths: Set<string> }>()
  // 대화·작업 → 프로젝트(이벤트를 그 프로젝트 창으로 보낸다). 모르면 undefined
  const projectOfConversation = (id: string | undefined): string | undefined => {
    if (!id) return undefined
    try {
      const current = conversations.currentId(id)
      return conversations.projectOf(id) ?? conversations.projectOf(current)
        ?? (db.prepare('SELECT project_id AS projectId FROM tasks WHERE conversation_id=? LIMIT 1').get(current) as { projectId: string } | undefined)?.projectId
    } catch { return undefined }
  }
  const projectOfSession = (sessionId: string): string | undefined => {
    if (conversations.title(sessionId) !== undefined) return projectOfConversation(sessionId)
    const row = db.prepare('SELECT conversation_id AS id FROM sessions WHERE id=? OR provider_session_id=?').get(sessionId, sessionId) as { id: string } | undefined
    return projectOfConversation(row?.id ?? sessionId)
  }
  const advancedWindow = (win: BrowserWindow) => windows.kindOf(win) === 'main' && windows.state(win).mode === 'advanced'
  // 메신저와 이전 창 기반 요청은 기존 표시 경로를 유지한다.
  const permissions = new PermissionQueue((request, target) => {
    const win = target === undefined ? registry.focusedOrLast() : registry.get(target)
    if (!registry.eligible(win)) { log.info('window', `permission popup target unavailable window=${target ?? '-'}`); return }
    win.webContents.send(PERMISSION_EVENT, request)
    if (request) { if (!win.isFocused()) win.flashFrame(true); win.show(); win.focus() }
    else tabPermissions.flashUnread(win, false)
  }, (request, conversationId) => {
    // 세션(팀원은 맡긴 대화) 기준 한 경로: 열린 탭 → 보고 있는 창 → 어디에도 없으면 목록·알림
    if (conversationId) {
      const target = tabPermissions.target(conversationId)
      log.info('window', `permission ${request.id} conversation=${conversationId} -> ${typeof target === 'number' ? `window ${target}` : chatTabs.windowFor(conversationId) ? 'tab' : 'list'}`)
      return target
    }
    const projectId = projectOfSession(request.sessionId)
    const requestingWindow = caller(), focusedWindow = registry.focusedOrLast()
    const win = projectId && registry.eligible(requestingWindow) && registry.projectOf(requestingWindow) === projectId ? requestingWindow
      : projectId && registry.projectOf(focusedWindow) === projectId ? focusedWindow : registry.targetFor(projectId)
    log.info('window', `permission ${request.id} project=${projectId ?? '-'} -> window ${win?.id ?? '-'}`)
    return win?.id
  }, (id, request, attention) => tabPermissions.changed(request && attention ? id : undefined))
  const tabPermissions = new TabPermissionRouting(registry, chatTabs, permissions, advancedWindow, projectOfConversation)
  const requestId = (id: string) => conversations.requestId(id)
  const openWeb = async (url: string) => {
    try { webUrl(url) } catch (e) { log.warn('app', `open blocked: ${protocolOf(url)}`); throw e }
    await shell.openExternal(url)
  }
  const adapters = { claude: new ClaudeAdapter(undefined, app.getPath('userData')), codex: new CodexAdapter(undefined, path.join(app.getPath('userData'), 'codex-features.json'), (message, account, conversationId) => {
    log.info('codex', message)
    showSandboxNotice(db, account.id, conversationId, () => conversations.infoMessage(conversationId!, account.id, message))
  }, openWeb) }
  const accounts = new Accounts(db, app.getPath('userData'), adapters)
  const accountPrivacy = new AccountPrivacySettings(adapters.codex, app.getPath('userData'))
  const commands = new Commands(db, adapters)
  const plugins = new ClaudePlugins(adapters.claude)
  adapters.claude.onModsChanged = sessionId => registry.send(registry.all(), CLAUDE_MODS_CHANGED, sessionId)
  const codexPlugins = new CodexPlugins(adapters.codex, (accountId, cwd) => {
    const projectIds = new Set(registry.all().map(win => registry.projectOf(win) ?? undefined))
    for (const projectId of projectIds) {
      if (mcpCwd(projectId) !== cwd) continue
      const targets = projectId ? registry.windowsFor(projectId) : registry.all().filter(win => !registry.projectOf(win))
      registry.send(targets, CODEX_PLUGINS_CHANGED, { accountId, cwd, projectId })
    }
  })
  const mcp = new McpSettings(adapters, openWeb)
  const mcpCwd = (projectId?: string) => {
    if (!projectId) return ensureWorkspace(db, app.getPath('home')).path
    const project = getProject(db, projectId)
    if (!project) throw new Error(t('ai:projectMissing'))
    return project.path
  }
  accounts.confirm = (message, action) => confirm.ask({ title: action, message, confirmLabel: action, danger: true })
  accounts.onRemoved = id => commands.forget(id)
  const rules = new Rules(db, app.getPath('userData'))
  const usageReviews = new WeakMap<BrowserWindow, { review: UsageReview; projectId: string | null; provider: Provider; fingerprint: string }>()
  const reviewingUsage = new WeakMap<BrowserWindow, { request: string; result: Promise<UsageReview> }>()
  const usageContext = (projectId: string | null) => {
    const root = projectId === null ? null : rootOf(projectId)
    const userData = app.getPath('userData')
    const worker = readWorkerRules(userData)
    const global = rules.globalRulesFile()
    // 전역 규칙의 사용량 묶음 자체는 비교 대상에서 뺀다(검토할 내용이 그 묶음이라)
    const sources = [...rules.comparisonSources(root).map(s => s.file === global ? { ...s, body: withoutUsage(s.body) } : s), { label: t('main:teamRules'), body: formatWorkerRules(worker), file: worker.file }]
    return { userData, root, sources, global, fingerprint: rulesFingerprint([...sources, { label: global, body: rules.usage().body }]) }
  }
  const sendChatEvent = (message: ChatEvent) => {
    const projectId = projectOfConversation(message.conversationId)
    let projectFile: string | undefined
    if (projectId && message.event.t === 'file') {
      try {
        const file = resolveFile(rootOf(projectId), message.event.path)
        if (!file.outside && file.relPath) projectFile = file.relPath
      } catch (e) { log.warn('follow', `file path: ${String(e)}`) }
    }
    const { event } = message
    if (event.t === 'titleChanged') {
      const tab = chatTabs.conversation(message.conversationId)
      if (tab?.leadAccountId === event.accountId && tab.title !== event.title) chatTabs.update({ ...tab, title: event.title })
    }
    const payload = { ...message, projectId, projectFile }
    if (event.t === 'leadTransition') registry.broadcast(CHAT_EVENT, payload)
    else registry.sendToProject(projectId, CHAT_EVENT, payload)
    if (projectId && (event.t === 'refresh' || event.t === 'rekeyed') && registry.windowsFor(projectId).length) {
      const settingsId = opener.settingsTeamTarget?.()?.conversationId
      const settingsWindow = opener.settingsWindow?.()
      const targetId = event.t === 'rekeyed' ? event.to : message.conversationId
      if (settingsId && settingsWindow && !settingsWindow.isDestroyed() && conversations.currentId(settingsId) === targetId)
        settingsWindow.webContents.send(CHAT_EVENT, payload)
    }
    if (event.t === 'rekeyed') {
      addons.rekey(event.from, event.to)
      permissions.rekeyConversation(event.from, event.to)
      chatTabs.rekey(event.from, event.to, event.accountId, event.provider)
      if (message.leadSwitching) registry.broadcast(CHAT_EVENT, {
        conversationId: event.from, event: { t: 'leadTransition', phase: 'moved', to: event.to }, version: message.version
      } satisfies ChatEvent)
    }
  }
  const conversations = new Conversations(db, app.getPath('userData'), permissions,
    (conversationId, event, version) => sendChatEvent({
      conversationId, event, version, requestId: requestId(conversationId), startedAt: conversations.startedAt(conversationId),
      awaitingFirstUserEcho: conversations.awaitingFirstUserEcho(conversationId),
      leadSwitching: event.t === 'leadTransition' || event.t === 'refresh' || event.t === 'idle' || event.t === 'rekeyed'
        ? conversations.leadSwitching(event.t === 'rekeyed' ? event.to : conversationId) : undefined,
      claudePendingInput: ['pendingInput', 'idle', 'error', 'user', 'inputSettled'].includes(event.t)
        ? conversations.claudePendingInput(conversationId) : undefined
    }), adapters, accounts, openWeb)
  const schedules = new ScheduleRepository(db)
  const holidays = new ScheduleHolidays(db, (url, options) => net.fetch(url, options))
  const alwaysAllowAddons = () => readSetting(db, 'addons.alwaysAllow') === 'on'
  const setAlwaysAllowAddons = (enabled: boolean) => {
    const value = enabled ? 'on' : 'off'
    saveSetting(db, 'addons.alwaysAllow', value)
    log.info('addons', `항상 허용 ${value}`)
  }
  const addonRepository = new AddonRepository(app.getPath('userData'), alwaysAllowAddons)
  addonRepository.moveFavorites(readOldFavorites(db))
  const addons = new Addons({
    messages: async id => (await reads.read(() => conversations.refreshForView(id, false))).messages, repository: addonRepository, pages: addonPages, confirm: confirm.ask, window: getWindow, openLink: openWeb,
    confirmRun: async (options, always) => {
      const answer = await confirm.choose(getWindow(), always ? { ...options, alwaysLabel: t('main:allowAlways'), defaultFocus: 'confirm' } : options)
      if (answer === 'always') setAlwaysAllowAddons(true)
      return answer
    },
    mcp: new AddonMcp(adapters.codex, async () => (await accounts.list()).find(row => row.account.provider === 'codex' && row.login === 'ok')?.account, () => mcpCwd()),
    createWindow: (title, webPreferences) => new BrowserWindow({ title, width: 900, height: 680, autoHideMenuBar: true, webPreferences }),
    resolveConversation: id => conversations.currentId(id),
    onRun: event => {
      const projectId = projectOfConversation(event.conversationId)
      if (projectId) registry.sendToProject(projectId, ADDONS_EVENT + ':run', { ...event, projectId })
    },
    changed: () => registry.broadcast(ADDONS_EVENT, undefined)
  })
  conversations.orchestra.addonTools = addons.tools
  events.on('turn.finished', ({ conversationId }) => addons.turnFinished(conversationId))
  ipcMain.handle(ADDON_CALL_CHANNEL, async (event, method: unknown, args: unknown): Promise<IpcResult<unknown>> => {
    try { return { ok: true, data: await logOp('addons', `화면 요청 ${String(method)}`, () => addons.call(event, method, args)) } }
    catch (e) { return { ok: false, error: errMsg(e) } }
  })
  const scheduleChanged = () => registry.broadcast(SCHEDULE_EVENT, undefined)
  const messenger = new MessengerRooms(db)
  const suggestions = new ScheduleSuggestions(db)
  let lastUnreadTotal = messenger.unreadTotal()
  const messengerChanged = () => {
    registry.broadcast(MESSENGER_EVENT, undefined)
    try {
      const total = messenger.unreadTotal()
      if (total !== lastUnreadTotal) {
        opener.unreadChanged(total)
        lastUnreadTotal = total
      }
    } catch (e) { log.error('messenger', `안 읽음 배지 갱신 실패: ${errMsg(e)}`) }
  }
  // 창마다 지금 보이는 메신저 방: 포커스된 창에 열린 방은 알림 카드·안 읽음을 만들지 않는다(작업 알림의 "봤음"과 같은 규칙)
  const roomViewing = new WeakMap<BrowserWindow, string | null>()
  const roomSeen = (roomId: string) => registry.all().some(w => roomViewing.get(w) === roomId && w.isFocused() && w.isVisible() && !w.isMinimized())
  const addUnread = (roomId: string, why: string) => {
    if (roomSeen(roomId)) return false
    try { messenger.addUnread(roomId); log.info('messenger', `안 읽음 ${why} room=${roomId}`); return true } catch (e) { log.error('messenger', `안 읽음 기록 실패 room=${roomId}: ${errMsg(e)}`); return false }
  }
  const readRoom = (win: BrowserWindow) => {
    const roomId = roomViewing.get(win)
    if (roomId && win.isFocused() && win.isVisible() && !win.isMinimized()) try { if (messenger.markRead(roomId)) messengerChanged() } catch (e) { log.warn('messenger', `안 읽음 지우기 실패: ${errMsg(e)}`) }
  }
  // 메신저 방 대화의 AI 답이 정상으로 끝났는데(오류·중지 제외) 그 방을 보고 있지 않으면 안 읽음
  events.on('turn.finished', ({ conversationId, status }) => {
    if (status !== 'done') return
    const roomId = messenger.roomOfConversation(conversationId)
    if (roomId) addUnread(roomId, 'AI 답')
  })
  events.on('lead.changed', () => messengerChanged())
  // 방을 연 채로 숨었던 창이 다시 앞에 오면 읽은 것으로
  app.on('browser-window-focus', (_e, win) => readRoom(win))
  const scheduleScheduler = new ScheduleScheduler(schedules, notices => {
    notices = notices.filter(notice => notice.kind !== 'check')
    if (!notices.length) return
    const rooms = recordScheduleAlerts(messenger, ensureWorkspace(db, app.getPath('home')).projectId, notices)
    for (const roomId of new Set(rooms.values())) addUnread(roomId, '일정 알림')
    if (rooms.size) messengerChanged()
    notifySchedule(notices, rooms, roomSeen)
  }, scheduleChanged, (notice, now, scheduled) => {
    const projectId = ensureWorkspace(db, app.getPath('home')).projectId
    const rows = summaryAlertRows(notice, localDay(now))
    const signature = JSON.stringify(notice.items.map(item => [item.id, item.date, item.endDate, item.daysRemaining, item.title, item.time, item.endTime, item.notes, item.status, item.started, item.overdueCount]).sort())
    const room = messenger.addSummary(projectId, noticeTitle(notice), rows, signature, now, scheduled)
    if (!room) return
    addUnread(room, '일정 안내')
    messengerChanged()
    notifySchedule([notice], new Map([[notice.key, room]]), roomSeen)
  })
  const openRoomData = async (roomId: string) => {
    const room = messenger.room(roomId)
    const conversation = room.conversationId ? await conversations.findMessengerConversation(room.projectId, room.conversationId) : null
    return { room, conversation }
  }
  const workChanged = () => { scheduleChanged(); messengerChanged() }
  events.on('turn.started', workChanged)
  events.on('turn.finished', workChanged)
  events.on('permission.requested', workChanged)
  events.on('permission.answered', workChanged)
  events.on('task.finished', ({ status }) => { if (status === 'question') workChanged() })
  const question = db.prepare("SELECT 1 FROM tasks WHERE conversation_id=? AND status='question' LIMIT 1")
  const working = (id: string) => conversations.isTurnActive(id)
  const waitingForReply = (id: string) => permissions.waitingForReply(id) || !!question.get(id)
  const activeOccurrence = (id: string, date: string) => {
    const item = scheduleDetail(schedules, id, date)
    if (item.status && item.status !== 'later' || schedules.schedules().find(row => row.id === id)?.droppedAt)
      throw new Error(t('main:scheduleInactive'))
    return item
  }
  const startOccurrence = async (id: string, date: string, provider?: Provider, accountId?: string, openOnly?: boolean,
    source?: ReturnType<MessengerRooms['room']>) => {
    const result = db.transaction(() => {
      const item = activeOccurrence(id, date)
      const projectId = source?.projectId ?? ensureWorkspace(db, app.getPath('home')).projectId
      const target = messenger.start(projectId, { scheduleId: id, date, title: item.title, body: item.notes ?? '' }, source?.id)
      const room = messenger.room(target)
      if (room.conversationId) return target
      if (openOnly) return { room, conversation: null }
      if (provider !== 'claude' && provider !== 'codex') throw new Error(t('main:chooseChatAccount'))
      const conversation = conversations.create(room.projectId, item.title, provider, 'default', undefined, accountId)
      const attached = messenger.attach(room.id, conversation.id)
      return { room: attached, conversation, prompt: [t('main:schedulePrompt', { title: item.title }), item.date, item.time, item.endTime, item.notes].filter(Boolean).join('\n') }
    })()
    messengerChanged()
    scheduleChanged()
    return typeof result === 'string' ? openRoomData(result) : result
  }
  // 자동 정리는 목록을 읽을 때와 한 시간마다
  const messengerTidy = setInterval(() => { try { if (messenger.autoTidy()) messengerChanged() } catch (e) { log.warn('messenger', `자동 정리 실패: ${errMsg(e)}`) } }, 60 * 60 * 1000)
  messengerTidy.unref?.()
  const addSchedule = (input: unknown) => {
    const item = schedules.add(input)
    scheduleScheduler.refresh()
    return item
  }
  const markSchedule = (id: string, date: string, state: OccurrenceState | 'pending') => {
    schedules.mark(id, date, state)
    scheduleScheduler.refresh()
    messengerChanged()
    return { id, date, state }
  }
  const changeSchedule = (id: string, date: string, input: unknown) => {
    const item = schedules.change(id, date, input)
    scheduleScheduler.refresh()
    messengerChanged()
    return item
  }
  const dropSchedule = (id: string, date?: string) => {
    schedules.drop(id, Date.now(), date)
    scheduleScheduler.refresh()
    messengerChanged()
  }
  const historyCount = (value: number): number => {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(t('main:scheduleHistory'))
    return value
  }
  const setScheduleNotifications = (id: string, enabled: boolean) => {
    const result = schedules.setNotifications(id, enabled)
    scheduleScheduler.refresh()
    return result
  }
  conversations.orchestra.scheduleTools = {
    add: addSchedule,
    start: (conversationId, id, date) => {
      const item = activeOccurrence(id, date)
      messenger.startInConversation(conversationId, id, date, item.title)
      messengerChanged()
      scheduleChanged()
      return { id, date, started: true }
    },
    list: (offset = 0) => {
      const { date, today, ongoing, upcoming, recent, older, more } = buildScheduleView(schedules, historyCount(offset))
      return { date, today, ongoing, upcoming, recent, older, more, unscheduled: readSchedulePanel(schedules, date, date.slice(0, 7) + '-01').unscheduled }
    },
    change: changeSchedule, drop: dropSchedule, mark: markSchedule, setNotifications: setScheduleNotifications,
    search: (query, offset) => searchScheduleRecords(schedules, query, historyCount(offset ?? 0))
  }
  let restartMessage = takeRestartMessage(app.getPath('userData'))
  const codexConnections = new CodexConnections(path.join(app.getPath('userData'), 'codex-features.json'), state => {
    registry.broadcast(CHAT_EVENT, { conversationId: '', event: { t: 'codexRemoteChanged', state }, version: 0 })
  })
  accounts.closeSessions = async id => {
    // CLI 종료 시 leaveCli가 리드를 다시 준비할 수 있어 대화는 그 뒤에 닫는다.
    await terminalService.closeAccount(id)
    await Promise.all([conversations.closeAccount(id), mcp.closeAccount(id), codexPlugins.closeAccount(id), codexConnections.close(id)])
  }
  let shown!: () => void
  const windowShown = new Promise<void>(resolve => { shown = resolve })
  conversations.onStatusChanged = status => registry.broadcast(CHAT_EVENT, { conversationId: '', event: { t: 'statusChanged', status }, version: 0 })
  // 계정 추가·이름 바꾸기·연결 끊기·지우기: 설정 목록·대화창 팀 줄 등 모든 화면이 바로 다시 읽게 알린다
  const clearScreens = (accountId: string) => {
    mcp.screens.clear(accountId)
    plugins.screens.clear(accountId)
    codexPlugins.screens.clear(accountId)
  }
  events.on('account.changed', ({ accountId }) => {
    clearScreens(accountId)
    registry.broadcast(CHAT_EVENT, { conversationId: '', event: { t: 'accountsChanged', accountId }, version: 0 })
  })
  const sendTurnState = (conversationId: string, active: boolean) =>
    sendChatEvent({ conversationId, event: { t: 'turnState', active }, version: 0 })
  events.on('turn.started', ({ conversationId }) => sendTurnState(conversationId, true))
  events.on('turn.finished', ({ conversationId }) => sendTurnState(conversationId, false))
  // 옮기기(16)가 남긴 예전 한울 리드 세션 표시는 창이 뜬 뒤 뒤에서 붙인다
  const startBackground = () => { shown(); scheduleScheduler.start(); conversations.orchestra.start(); void conversations.processPendingTags().catch(e => log.warn('migrate', `pending tags: ${String(e)}`)) }
  let checksStarted = false
  const startChecks = () => {
    if (checksStarted) return
    checksStarted = true
    void conversations.refreshStatus()
  }
  conversations.attachmentThumbnail = data => nativeImage.createFromDataURL(data).resize({ width: 80, height: 80 }).toDataURL()
  // 창마다 지금 보이는 대화(화면이 알려 줌): 그 대화를 보고 있으면 알림을 띄우지 않는다
  const viewing = new WeakMap<BrowserWindow, string | null>()
  const watchingTabFocus = new WeakSet<BrowserWindow>()
  const miniPrestartWindows = new WeakSet<BrowserWindow>()
  const miniPrestartRequests = new WeakMap<BrowserWindow, { key: string; result: Promise<{ draftId: string; ready: boolean }> }>()
  const teamActivity = (accountId: string) => {
    const lead = conversations.leadAccountWork(accountId), worker = conversations.orchestra.accountWork(accountId)
    return { activity: combineWorkActivity([lead, worker]), status: workActivityLabel(worker) ? 'work' as const : workActivityLabel(lead) ? 'chat' as const : 'idle' as const }
  }
  const publishTeamActivity = (accountId?: string) => {
    if (accountId) registry.broadcast(CHAT_EVENT, { conversationId: '', event: { t: 'teamActivity', accountId, ...teamActivity(accountId) }, version: 0 })
  }
  const leadActivity = (id: string, activity = conversations.leadWork(id), unread = false) => {
    chatTabs.activityChanged(id, 'lead', activity, unread)
    publishTeamActivity(conversations.leadAccountId(id))
    if (messenger.roomOfConversation(id)) messengerChanged()
  }
  events.on('turn.finished', ({ conversationId, status }) => leadActivity(conversationId, undefined, status !== 'cancelled'))
  conversations.onLeadWorkChanged = leadActivity
  events.on('task.started', ({ conversationId, taskId }) => {
    chatTabs.activityChanged(conversationId, taskId, conversations.orchestra.taskWork(taskId))
    publishTeamActivity(conversations.orchestra.taskAccountId(taskId))
  })
  events.on('task.finished', ({ conversationId, taskId, status }) => {
    chatTabs.activityChanged(conversationId, taskId, false, status === 'done' || status === 'error' || status === 'question')
    publishTeamActivity(conversations.orchestra.taskAccountId(taskId))
  })
  const noticeMain = () => registry.recent().find(w => windows.kindOf(w) === 'main' && registry.eligible(w))
  const notifier = startNotifier(db, () => {
    const win = noticeMain()
    if (!win) opener.mainForNotice()
    return win ?? null
  }, conversations, projectId => registry.windowsFor(projectId).find(w => windows.kindOf(w) === 'main' && registry.eligible(w)), win => {
    const tab = chatTabs.selected(win)
    return tab === undefined ? viewing.get(win) ?? null : tab?.id ?? null
  },
    conversationId => {
      const current = conversations.currentId(conversationId), roomId = messenger.roomOfConversation(current)
      if (!roomId) return undefined
      return {
        title: messenger.room(roomId).title ?? conversations.title(current) ?? t('ai:chat'),
        preview: () => conversations.snapshot(current).messages.filter(m => m.role === 'lead' && m.text.trim()).pop()?.text,
        open: () => opener.openMessengerRoom(roomId)
      }
    }, {
      seen: id => tabPermissions.seen(id),
      running: id => {
        const running = chatTabs.runningForNotification(id)
        return running === undefined ? undefined : running || conversations.orchestra.hasRunningTasks(id)
      },
      open: id => {
        const conversation = chatTabs.conversation(id)
        if (conversation && registry.eligible(chatTabs.windowFor(id)) && chatTabs.activate(conversation)) return true
        if (noticeMain()) return false
        // 새 창의 배정 화면이 준비된 뒤 알림의 대화를 전달한다.
        const current = conversations.currentId(id), projectId = projectOfConversation(current)
        const win = opener.mainForNotice()
        if (projectId) win.once('show', () => {
          if (!win.isDestroyed()) win.webContents.send(OPEN_CONVERSATION_EVENT, {
            projectId, conversationId: current, conversation: conversations.openConversation(current), project: getProject(db, projectId) ?? undefined
          })
        })
        return true
      }
    })
  conversations.orchestra.onUsageSolo = (id, teammateStopPercent) => notifier.usageSolo(id, teammateStopPercent)
  conversations.orchestra.onTeamModeChanged = (conversationId, mode) => registry.broadcast(CHAT_EVENT, { conversationId, event: { t: 'teamModeChanged', mode }, version: 0 })
  conversations.orchestra.onProgress = message => {
    if (message.event.t === 'workActivity' && message.taskId) {
      chatTabs.activityChanged(message.conversationId, message.taskId, message.event.activity)
      publishTeamActivity(conversations.orchestra.taskAccountId(message.taskId))
    }
    sendChatEvent(message)
  }
  const results = new ResultFiles(id => { const project = conversations.projectOf(id); try { return project ? rootOf(project) : undefined } catch { return undefined } }, {
    openPath: file => shell.openPath(file), showItem: file => shell.showItemInFolder(file), copyFile: (from, to) => copyFile(from, to),
    saveDialog: async defaultPath => {
      const win = getWindow()
      const opts: Electron.SaveDialogOptions = { title: t('main:saveAs'), defaultPath }
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      return r.canceled || !r.filePath ? null : r.filePath
    } }, id => conversations.resultFiles(id))
  const rootOf = (projectId: string): string => {
    const p = getProject(db, projectId)
    if (!p) throw new Error(t('ai:projectMissing'))
    return p.path
  }
  const inspectBrowserFile = (file: string) => browserFile(file, async url => {
    const response = await net.fetch(url, { method: 'HEAD' })
    const mime = response.headers.get('content-type')?.split(';')[0] ?? ''
    await response.body?.cancel()
    return mime
  })
  const browserFileMime = async (file: string) => (await inspectBrowserFile(file)).mime
  const workspaceWindow = (win: BrowserWindow, projectId: string) =>
    !win.isDestroyed() && registry.projectOf(win) === projectId && windows.state(win).mode === 'advanced'
  const preparePreview = async (win: BrowserWindow, projectId: string, file: string) => {
    if (!workspaceWindow(win, projectId)) throw new Error(t('main:advancedOnly'))
    const target = await preparePreviewFile(rootOf(projectId), file, browserFileMime)
    if (!workspaceWindow(win, projectId)) throw new Error(t('main:projectWindowChanged'))
    if (target.outside) {
      const existing = outsidePreviews.get(win)
      const paths = existing?.projectId === projectId ? existing.paths : new Set<string>()
      paths.add(target.path)
      outsidePreviews.set(win, { projectId, paths })
    }
    return target
  }
  const outsidePreviewAllowed = (projectId: string, file: string) => {
    const win = caller()
    const preview = win && outsidePreviews.get(win)
    return !!preview && preview.projectId === projectId && preview.paths.has(file) && workspaceWindow(win, projectId)
      && path.resolve(file) === resolveFile(rootOf(projectId), file).absolutePath
  }
  conversations.orchestra.openResult = async (id, name, input, external, workerProjectId) => {
    const projectId = workerProjectId === undefined ? projectOfConversation(id) : workerProjectId ?? undefined
    const projectWindows = registry.windowsFor(projectId)
    const result = await openProjectResult(name, input, external, projectId, {
      windows: projectWindows, advanced: win => windows.state(win).mode === 'advanced',
      preview: (win, file) => preparePreview(win, projectId!, file),
      external: url => shell.openExternal(url),
      open: (win, target) => {
        if (!workspaceWindow(win, projectId!)) throw new Error(t('main:projectWindowChanged'))
        return browsers.openResult(win, projectId!, target, 'ai')
      }
    })
    if (!result.opened && result.reason === 'advanced_mode_required') {
      for (const win of projectWindows) browsers.send({ type: 'resultNotice', message: result.message }, win)
    }
    const outcome = result.opened ? result.kind === 'external' ? result.kind : `${result.kind} tab=${result.tabId}` : result.reason
    log.info('browser', `${name} project=${projectId ?? 'none'} ${outcome}`)
    return result
  }

  const bookmarks = new Bookmarks({
    read: () => readSetting(db, 'browser.bookmarks'),
    save: value => saveSetting(db, 'browser.bookmarks', value)
  }, {
    fetch: source => fetchIcon(source, (url, options) => browserSession.fromPartition(BROWSER_PARTITION).fetch(url, options)),
    changed: items => registry.broadcast(BROWSER_EVENT, { type: 'bookmarks', items } satisfies BrowserEvent),
    failed: reason => log.warn('browser', 'bookmark icon: ' + reason)
  })
  const siteAccess = new SiteAccess({ read: () => readSetting(db, 'browser.allowedSites'), save: value => saveSetting(db, 'browser.allowedSites', value) },
    { read: () => readSetting(db, 'browser.siteDefault'), save: value => saveSetting(db, 'browser.siteDefault', value) })
  browsers.onPage = (id, address) => address === undefined ? siteAccess.closed(id) : siteAccess.moved(id, address)
  /** 프로젝트 안의 파일인지(바로가기를 풀어서 본다) */
  const projectFile = (projectId: string, address: string): boolean => {
    try {
      const url = new URL(address)
      return url.protocol === 'file:' && !url.hostname && isInside(realAbsolute(rootOf(projectId)), realAbsolute(fileURLToPath(url)))
    } catch { return false }
  }
  const aiBrowser = new AiBrowser({
    browsers, access: siteAccess, projectFile,
    windowOf: projectId => projectId ? registry.windowsFor(projectId).find(win => workspaceWindow(win, projectId)) : undefined,
    ask: (win, site) => confirm.choose(win, {
      title: t('main:siteTitle'),
      message: t('main:siteMessage', { site }),
      confirmLabel: t('main:allowOnce'), alwaysLabel: t('main:allowAlways'), cancelLabel: t('main:deny')
    })
  })
  events.on('turn.started', ({ conversationId }) => aiBrowser.started(conversationId))
  conversations.orchestra.useBrowser = (id, name, args, workerProjectId) =>
    aiBrowser.call(id, name, args, workerProjectId === undefined ? projectOfConversation(id) : workerProjectId ?? undefined)

  clearPluginDirs(app.getPath('userData'))
  // 한울 도구 연결기가 앱을 다시 켠 뒤 바로 찾을 수 있게 브리지를 먼저 연다(연결 파일 기록)
  void conversations.orchestra.bridge.start().catch(e => log.error('bridge', `start: ${String(e)}`))
  // 터미널 출력은 연 창으로만(그 창을 닫으면 터미널도 닫힌다). 연 창을 모르면 모든 창(화면이 터미널 번호로 걸러낸다)
  const terminals = new Terminals((event, owner) => {
    if (owner === undefined) { registry.broadcast(TERMINAL_EVENT, event); return }
    const win = registry.get(owner); if (win) win.webContents.send(TERMINAL_EVENT, event)
  })
  const terminalService = new TerminalService(db, terminals, conversations, app.getPath('userData'), rootOf, conversations.orchestra.bridge,
    (terminalId, conversation) => sendChatEvent({ conversationId: conversation.id, event: { t: 'cliResumed', terminalId, conversation }, version: 0 }),
    (conversationId, terminalId, running, unread) => chatTabs.activityChanged(conversationId, terminalId, running, unread))
  const projectTasks = new ProjectTasks(db, terminals, rootOf)
  const cloneOwners = new Map<string, number>()
  const clones = new GitClones(event => {
    const win = registry.get(cloneOwners.get(event.cloneId))
    if (win) win.webContents.send(GIT_CLONE_EVENT, event); else registry.broadcast(GIT_CLONE_EVENT, event)
    if (event.done) cloneOwners.delete(event.cloneId)
  }, (name, folder) => addProject(db, name, folder))
  const editorFiles = new Map<number, { path: string; dirty: boolean }[]>()
  const applyEditorFiles = () => permissions.setEditorFiles([...editorFiles.values()].flat())
  /** 창 하나를 닫거나 다시 읽음: 그 창의 권한 창·터미널·편집기 파일만 정리한다(닫힘이면 폴더 감시도) */
  const copies = new WorkingCopies(path.join(app.getPath('userData'), 'workingCopies'))
  const owners = new Map<number, object>()
  const editor = () => {
    const win = caller()
    if (!win) throw new Error('Missing editor window')
    return win
  }
  const owner = () => {
    const id = editor().id
    if (!owners.has(id)) owners.set(id, {})
    return owners.get(id)!
  }
  const windowReset = (windowId: number, reason: string, closed: boolean) => {
    editorSessions.disconnect(windowId)
    const lease = owners.get(windowId)
    if (lease) copies.release(lease)
    owners.delete(windowId)
    log.info('window', `reset ${windowId} ${reason}`)
    permissions.denyTarget(windowId, reason)
    projectTasks.resetOwner(windowId)
    void terminals.closeOwned(windowId)
    if (editorFiles.delete(windowId)) applyEditorFiles()
    if (closed) {
      chatTabs.remove(windowId)
      void stopWatch(String(windowId)).catch(e => log.warn('watch', `stop ${windowId}: ${errMsg(e)}`))
    }
  }
  const subagentWatches = new WeakMap<Electron.WebContents, Map<string, () => void>>()
  const handlers: Handlers = {
    'help.info': hanulInfo,
    'help.hanulLicense': readHanulLicense,
    'help.openSourceLicenses': readOpenSourceLicenses,
    'help.openElectronLicense': openElectronLicense,
    'help.openLogs': openLogs,
    'help.openGithub': openGithub,
    'help.checkUpdates': () => checkForUpdates(readUpdateSettings(db).mode !== 'none'),
    'codexPlugins.cached': (id, projectId) => codexPlugins.screens.peek(accounts.get(id), mcpCwd(projectId)),
    'codexPlugins.list': (id, projectId, forceReload) => codexPlugins.list(accounts.get(id), mcpCwd(projectId), forceReload),
    'codexPlugins.action': (id, projectId, request) => codexPlugins.action(accounts.get(id), mcpCwd(projectId), request),
    'plugins.cached': (id, projectId, available) => plugins.screens.peek(accounts.get(id), mcpCwd(projectId), available),
    'plugins.list': (id, projectId, available) => plugins.list(accounts.get(id), mcpCwd(projectId), available),
    'plugins.action': (id, projectId, request, available) => plugins.action(accounts.get(id), mcpCwd(projectId), request, available),
    'plugins.mods': id => plugins.snapshot(id),
    'plugins.render': (id, request) => plugins.render(id, request),
    'plugins.modAction': (id, request) => plugins.modAction(id, request),
    'mcp.cached': (id, projectId) => mcp.screens.peek(accounts.get(id), mcpCwd(projectId)),
    'mcp.status': (id, projectId) => mcp.status(accounts.get(id), mcpCwd(projectId)),
    'mcp.action': (id, projectId, action, name, value) => mcp.action(accounts.get(id), mcpCwd(projectId), action, name, value),
    'ai.startChecks': async () => {
      await windowShown
      setImmediate(startChecks)
    },
    'addons.theme': theme => addonPages.theme(theme),
    'addons.list': () => addons.list(),
    'addons.proposals': id => addons.proposals(id),
    'addons.decide': (conversationId, id, save, patch) => addons.decide(conversationId, id, save, patch),
    'addons.update': (id, patch) => addons.update(id, patch),
    'addons.order': ids => addons.order(ids),
    'addons.exportMany': ids => addons.exportMany(ids),
    'addons.rename': (id, name) => addons.rename(id, name),
    'addons.remove': id => addons.remove(id),
    'addons.export': id => addons.export(id),
    'addons.import': () => addons.import(),
    'addons.allow': id => addons.allow(id),
    'addons.openPage': id => addons.openPage(id),
    'addons.openWindow': id => addons.openWindow(id),
    'addons.run': (id, input) => addons.run(id, input),
    'addons.stop': id => addons.stop(id),
    'messenger.unreadBadge': () => {
      const total = messenger.unreadTotal()
      return { total, text: badgeText(total) }
    },
    'messenger.rooms': projectId => {
      const rooms = messenger.rooms(projectId)
      if (messenger.unreadTotal() !== lastUnreadTotal) messengerChanged()
      return rooms.map(room => room.kind === 'chat' && room.conversationId
        ? { ...room, preview: conversations.latestMessagePreview(room.conversationId), progress: workActivityLabel(conversations.leadWork(room.conversationId)) }
        : room)
    },
    'messenger.alerts': roomId => ({ room: messenger.room(roomId), items: messenger.alerts(roomId, waitingForReply, working) }),
    'messenger.accounts': () => (db.prepare('SELECT id FROM accounts').all() as { id: string }[]).map(row => row.id),
    'messenger.conversations': (projectId, accountId, ids) => conversations.messengerConversations(projectId, accountId, ids),
    'messenger.conversation': (projectId, id) => conversations.findMessengerConversation(projectId, id),
    'messenger.room': openRoomData,
    'messenger.suggestion': (roomId, action, provider, accountId, progress) => {
      const room = messenger.room(roomId)
      const alert = messenger.alerts(roomId).findLast(a => a.workRoomId === roomId)
      if (room.kind !== 'schedule' || room.completedAt || !alert?.actionable) return null
      const item = scheduleDetail(schedules, alert.scheduleId, alert.scheduleDate)
      const id = room.conversationId && conversations.currentId(room.conversationId)
      return suggestions.update(item, alert.createdAt, messenger.settings().suggest, action, progress,
        () => id ? conversations.snapshot(id).messages.filter(m => m.role === 'user' || m.role === 'lead')
          .map(({ role, text }) => ({ role, text })) : [],
        async (instructions, prompt) => {
          const account = (id && conversations.leadAccount(id)) || (provider && conversations.accountForLead(provider, accountId))
          if (!account) throw new Error(t('main:chooseChatAccount'))
          return ruleReviewTurn(adapters[account.provider], account, app.getPath('temp'), instructions, prompt, true)
        }, !!provider || !!(id && conversations.leadAccount(id)), messenger.endReminder(roomId, alert.id))
    },
    'messenger.startSchedule': async (roomId, alertId, provider, accountId, openOnly) => {
      const source = messenger.room(roomId)
      const alert = messenger.alerts(roomId).find(item => item.id === alertId)
      if (!alert?.actionable || source.supersededBy) throw new Error(t('main:scheduleInactive'))
      return startOccurrence(alert.scheduleId, alert.scheduleDate, provider, accountId, openOnly, source)
    },
    'schedule.start': (id, date, provider, accountId, openOnly) => startOccurrence(id, date, provider, accountId, openOnly),
    'messenger.createChat': (projectId, conversationId) => { const room = messenger.createChat(projectId, conversations.currentId(conversationId)); messengerChanged(); return room },
    'messenger.attach': (roomId, conversationId) => { const room = messenger.attach(roomId, conversations.currentId(conversationId)); messengerChanged(); scheduleChanged(); return room },
    'messenger.touch': roomId => { const room = messenger.touch(roomId); messengerChanged(); return room },
    'messenger.complete': roomId => {
      const room = messenger.complete(roomId, schedules)
      if (room.kind === 'schedule') scheduleScheduler.refresh()
      messengerChanged()
      return room
    },
    'messenger.reopen': roomId => { const room = messenger.reopen(roomId); messengerChanged(); return room },
    'messenger.continueNew': roomId => messenger.continueNew(roomId),
    'messenger.settings': patch => {
      if (patch === undefined) return messenger.settings()
      const next = messenger.saveSettings(patch)
      messenger.autoTidy()
      messengerChanged()
      return next
    },
    'schedule.add': addSchedule,
    'schedule.detail': (id, date) => scheduleDetail(schedules, id, date, waitingForReply, working),
    'schedule.overlaps': (date, time, endTime, id, recurrence) => checkScheduleOverlaps(schedules, date, time, endTime, id, recurrence),
    'schedule.openDetail': (id, date) => { scheduleDetail(schedules, id, date); opener.openScheduleDetail(id, date) },
    'schedule.change': changeSchedule,
    'schedule.setNotifications': setScheduleNotifications,
    'schedule.drop': dropSchedule,
    'schedule.holidays': year => holidays.read(app.getLocaleCountryCode().toUpperCase(), year),
    'schedule.panel': (date, month, older) => readSchedulePanel(schedules, date, month, older, Date.now(), waitingForReply, working),
    'schedule.search': (query, offset) => searchScheduleRecords(schedules, query, historyCount(offset ?? 0)),
    'schedule.mark': (id, date, state) => { markSchedule(id, date, state) },
    'schedule.settings': patch => {
      const settings = schedules.settings(patch)
      if (patch?.notifications !== undefined || patch?.summaryTimes !== undefined) scheduleScheduler.refresh()
      else if (patch !== undefined) scheduleChanged()
      return settings
    },
    'window.setPinned': value => windowStateChanged(windows.setPinned(value, caller())),
    'window.setLaunchAtLogin': value => { applyLoginItem(value === true); return windowStateChanged(windows.setLaunchAtLogin(value, caller())) },
    'window.setCloseAction': action => windowStateChanged(windows.setCloseAction(action, caller())),
    'window.setLoginShowMini': value => windowStateChanged(windows.setLoginShowMini(value, caller())),
    'window.setOpenOnLaunch': role => windowStateChanged(windows.setOpenOnLaunch(role, caller())),
    'window.state': () => windows.forDisplay(windows.state(caller())),
    'window.new': () => opener.newMain(),
    'window.openMain': () => opener.openMain(),
    'window.openMini': () => opener.openMini(),
    'window.openSettings': target => opener.openSettings(target),
    'window.settingsTeamTarget': () => {
      const target = opener.settingsTeamTarget?.()
      return target?.conversationId ? { conversationId: conversations.currentId(target.conversationId) } : target
    },
    'window.roomWindows': () => opener.roomWindows(),
    'messenger.viewing': roomId => {
      const win = caller()
      if (!win) return
      if (roomId !== null && typeof roomId !== 'string') throw new Error(t('main:invalidRoom'))
      roomViewing.set(win, roomId)
      tabPermissions.setViewing(win, roomId ? conversations.currentId(messenger.room(roomId).conversationId ?? '') || null : null)
      readRoom(win)
    },
    'window.startSchedule': (id, date) => {
      const item = activeOccurrence(id, date)
      opener.startSchedule(id, date, item.roomId ?? undefined)
    },
    'window.openRoom': roomId => { if (typeof roomId !== 'string' || !roomId) throw new Error(t('main:invalidRoom')); opener.openRoom(roomId) },
    'window.viewing': conversationId => { const w = caller(); if (w) { viewing.set(w, typeof conversationId === 'string' ? conversationId : null); tabPermissions.setViewing(w, typeof conversationId === 'string' ? conversationId : null) } },
    'chatTabs.restore': (projectId, useLast) => {
      const win = caller()
      if (!win || windows.state(win).mode !== 'advanced' || registry.projectOf(win) !== projectId) return null
      if (!watchingTabFocus.has(win)) {
        watchingTabFocus.add(win)
        win.on('focus', () => { chatTabs.markRead(win); tabPermissions.send(win) })
      }
      return chatTabs.restore(win, projectId, registry.ownedProject(win) === projectId || registry.restores(win), useLast === true)
    },
    'chatTabs.change': (projectId, action) => {
      const win = caller()
      if (!win || windows.state(win).mode !== 'advanced' || registry.projectOf(win) !== projectId) return null
      if (action.type === 'open' && action.origin?.conversationId === null && action.conversation) {
        const id = conversations.currentId(action.conversation.id)
        const account = conversations.leadAccount(id)
        if (account) action = { ...action, conversation: { ...action.conversation, id, provider: account.provider, leadAccountId: account.id } }
      }
      return chatTabs.change(win, projectId, action)
    },
    // 닫기는 창의 close 이벤트(index.ts)가 미니 숨김·그 창만 닫기·한울 끄기를 정한다
    'window.control': action => controlWindow(caller(), action),
    'window.maximized': () => caller()?.isMaximized() ?? false,
    'window.setProject': (projectId, exclusive) => {
      const win = caller()
      if (!win) throw new Error(t('main:windowMissing'))
      if (projectId !== null && typeof projectId !== 'string') throw new Error(t('main:invalidProject'))
      const previous = registry.projectOf(win)
      if (registry.setProject(win, projectId, exclusive === true)) return false
      if (previous !== projectId) { outsidePreviews.delete(win); chatTabs.remove(win.id); tabPermissions.send(win) }
      return true
    },
    'chat.remoteControl': (id, action) => conversations.remoteControl(id, action),
    'chat.claudeOptions': (id, outputStyle) => conversations.claudeOptions(id, outputStyle),
    'chat.refreshSettings': id => conversations.refreshSettings(id),
    'chat.revalidate': id => reads.read(() => conversations.revalidate(id)),
    'draft.settings': (id, key, value) => conversations.draftSettings(id, key, value),
    'chat.effort': id => conversations.effort(id),
    'chat.setEffort': (id, effort) => conversations.setEffort(id, effort),
    'accounts.workerEffort': (id, effort) => accounts.workerEffort(id, effort),
    'git.available': () => clones.available(),
    'git.status': id => gitStatus(rootOf(id)),
    'git.repositories': (id, refresh) => gitRepositories(rootOf(id), refresh === true),
    'git.repoStatus': (id, repo) => gitRepoStatus(rootOf(id), repo),
    'git.diff': (id, request) => gitFileDiff(rootOf(id), request),
    'git.diffFile': (id, file) => worktreeDiffRequest(rootOf(id), file),
    'git.diffSummary': (id, files) => worktreeDiffSummary(rootOf(id), files),
    'git.lineCounts': (id, repo, untracked) => repoLineCounts(rootOf(id), repo, untracked),
    'git.operate': (id, repo, operation) => gitOperate(rootOf(id), repo, operation, {
      confirm: async (action, paths) => {
        const revert = action === 'revert'
        return confirm.ask({
          title: revert ? t('main:revertTitle') : t('main:commitAllTitle'),
          message: revert
            ? `${paths.length === 1 ? t('main:revertFile', { path: paths[0] }) : t('main:revertFiles', { count: paths.length })}\n${t('main:revertNote')}`
            : t('main:commitAll', { count: paths.length }),
          confirmLabel: revert ? t('main:revert') : t('main:commit'), danger: revert
        })
      },
      trash: file => shell.trashItem(file)
    }),
    'git.pickParent': async () => {
      const opts: Electron.OpenDialogOptions = { title: t('main:cloneFolder'), properties: ['openDirectory'] }
      const win = getWindow()
      const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      return result.canceled ? null : result.filePaths[0] ?? null
    },
    'git.clone': (url, parent) => { const id = clones.start(url, parent), win = caller(); if (win) cloneOwners.set(id, win.id); return id },
    'git.cancelClone': id => clones.cancel(id),
    'app.openDesktop': (id, provider) => openDesktopApp(provider, rootOf(id), { protocolApp: scheme => app.getApplicationNameForProtocol(`${scheme}://`), openExternal: url => shell.openExternal(url) }),
    'fs.openExternal': (id, file, outside) => openExternalFile(rootOf(id), file, outside === true, file => shell.openPath(file)),
    'accounts.permissions': id => readPermissions(accounts.get(id)),
    'accounts.savePermissions': (id, mode, sandbox) => savePermissions(accounts.get(id), mode, sandbox, app.getPath('userData')),
    'accounts.privacy': id => accountPrivacy.read(accounts.get(id)),
    'accounts.savePrivacy': (id, key, enabled) => accountPrivacy.write(accounts.get(id), key, enabled),
    'links.openWeb': url => logOp('links', 'external browser', () => openWeb(url)),
    'links.openInWorkspace': (id, kind, input) => logOp('links', `open ${kind}`, async () => {
      const win = caller()
      if (!win || !workspaceWindow(win, id)) throw new Error(t('main:advancedOnly'))
      if (kind === 'browser') {
        const url = targetUrl(input)
        if (!url.startsWith('file:')) return browsers.openResult(win, id, { kind, url }, 'user')
        return browsers.openResult(win, id, { kind: 'preview', ...await preparePreview(win, id, fileURLToPath(url)) }, 'user')
      }
      if (kind !== 'preview') throw new Error(t('main:openMethod'))
      return browsers.openResult(win, id, { kind, ...await preparePreview(win, id, input) }, 'user')
    }),
    'accounts.list': async () => {
      await windowShown
      const rows = await accounts.list()
      const claudeDisabled = cliAutoUpdateDisabled('claude')
      return rows.map(row => ({ ...row, cliAutoUpdateDisabled: row.account.provider === 'claude' && claudeDisabled }))
    },
    'accounts.updateCli': id => updateCli(accounts.get(id).provider),
    'accounts.add': (provider, alias) => accounts.add(provider, alias),
    'accounts.rename': (id, alias) => accounts.rename(id, alias),
    'accounts.login': async id => { const result = await accounts.login(id); clearScreens(id); if (accounts.get(id).provider === 'codex') await Promise.all([mcp.closeAccount(id), codexPlugins.closeAccount(id)]); await conversations.refreshStatus(accounts.get(id).provider); return result },
    'accounts.workerModel': (id, model) => accounts.workerModel(id, model),
    'accounts.usage': async (id, conversationId, recheck) => {
      if (recheck === true) accounts.unblock(id)
      const usage = conversationId ? await conversations.orchestra.usageForTeam(conversationId, id) : await accounts.usage(id)
      if (!usage) throw new Error(t('main:usageRetry'))
      return usage
    },
    'accounts.loginCancel': id => accounts.cancelLogin(id),
    'accounts.loginInfo': (id, refresh) => accounts.loginInfo(id, refresh === true),
    'accounts.logout': async id => { const done = await accounts.logout(id); if (done) { commands.forget(id); void conversations.refreshStatus(accounts.get(id).provider) } return done },
    'accounts.remove': id => accounts.remove(id),
    'accounts.teamExclude': (id, excluded) => accounts.setTeamExcluded(id, excluded),
    'commands.list': async (provider, projectId, accountId) => {
      const cwd = rootOf(projectId)
      if (!accountId) return commands.list(provider, cwd)
      const account = accounts.get(accountId)
      if (account.provider !== provider) throw new Error(t('main:checkChatAccount'))
      // Claude가 이 계정에서 시작 시 받은 목록, 또는 제공자의 공식 명령 조회를 쓴다.
      return commands.cache.get(account.id, cwd) ?? adapters[provider].listCommands(account, cwd)
    },
    'settings.paneWidths': () => getPaneWidths(db),
    'settings.setPaneWidths': widths => setPaneWidths(db, widths),
    'rules.get': () => rules.snapshot(),
    'rules.getWorker': () => readWorkerRules(app.getPath('userData')),
    'rules.saveWorker': (content, expected) => saveWorkerRules(app.getPath('userData'), content, expected),
    'rules.resetWorker': () => resetWorkerRules(app.getPath('userData')),
    'rules.draftWorker': async (provider, history, request) => {
      const account = defaultAccount(db, provider)
      await windowShown
      const current = readWorkerRules(app.getPath('userData'))
      return draftWorkerRules(adapters[provider], account, app.getPath('home'), current, history, request)
    },
    'rules.getUsage': () => rules.usage(),
    'rules.reviewUsage': async (projectId, provider, draft) => {
      const owner = caller()
      if (!owner || (provider !== 'claude' && provider !== 'codex')) throw new Error(t('main:chooseReviewer'))
      const request = JSON.stringify([projectId, provider, draft])
      const running = reviewingUsage.get(owner)
      if (running?.request === request) return running.result
      if (running) throw new Error(t('main:reviewing'))
      const body = draft === null ? readDefaultUsage() : draft
      if (typeof body !== 'string') throw new Error(t('main:enterUsageRules'))
      const { root, sources, fingerprint } = usageContext(projectId)
      const known = usageReviews.get(owner)
      if (known?.fingerprint === fingerprint && known.review.body === body && known.projectId === projectId && known.provider === provider) return known.review
      usageReviews.delete(owner)
      const result = logOp('rules', `usage review ${provider}`, async () => {
        await windowShown
        const findings = body.trim()
          ? await reviewUsageRules(adapters[provider], defaultAccount(db, provider), root ?? app.getPath('home'), body, sources)
          : { duplicates: [], conflicts: [], edits: [], unresolved: [] }
        const review = { id: randomUUID(), body, ...findings }
        usageReviews.set(owner, { review, projectId, provider, fingerprint })
        return review
      }).finally(() => reviewingUsage.delete(owner))
      reviewingUsage.set(owner, { request, result })
      return result
    },
    'rules.applyUsage': id => {
      const owner = caller()
      const pending = owner && usageReviews.get(owner)
      if (!owner || !pending || pending.review.id !== id) throw new Error(t('main:reviewAgain'))
      if (unresolvedConflicts(pending.review).length) throw new Error(t('main:unresolvedRules'))
      const context = usageContext(pending.projectId)
      if (context.fingerprint !== pending.fingerprint) {
        usageReviews.delete(owner)
        throw new Error(t('main:rulesChanged'))
      }
      // 전역 규칙(사용량 묶음 + 바깥 줄 고치기)과 다른 규칙 파일(프로젝트·팀)을 한 번에 쓴다
      const files = [...new Set([context.global, ...pending.review.edits.map(edit => edit.file)])]
      const changes = files.map(file => {
        const edits = pending.review.edits.filter(edit => edit.file === file)
        const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
        return { file, text: file === context.global ? applyUsage(text, edits, pending.review.body) : applyEdits(text, edits) }
      })
      rules.writeReviewed(changes)
      log.info('rules', `usage section applied with ${pending.review.edits.length} edit(s) in ${changes.length} file(s)`)
      usageReviews.delete(owner)
      return rules.usage()
    },
    'rules.reviewPair': projectId => rules.reviewPair(projectId === null ? null : rootOf(projectId)),
    'rules.applyShared': (projectId, text, confirmed, expected) => rules.applyShared(projectId === null ? null : rootOf(projectId), text, confirmed, expected),
    'rules.sendChat': async (id, text) => {
      await windowShown
      startChecks()
      await conversations.readyForChat(conversations.snapshot(id).account!.provider)
      return conversations.sendAndWait(id, text)
    },
    'rules.startChat': async (projectId, provider) => {
      await windowShown
      startChecks()
      await conversations.checkModel(provider, 'default')
      const id = projectId ?? ensureWorkspace(db, app.getPath('home')).projectId
      return conversations.create(id, projectId === null ? t('main:editGlobalRules') : t('main:editProjectRules'), provider, 'default')
    },
    'rules.save': (text, target, expected) => rules.save(text, target, expected),
    'rules.change': action => rules.change(action),
    'rules.merge': choice => {
      rules.merge(choice)
      registry.broadcast(CHAT_EVENT, { conversationId: '', event: { t: 'firstRunDone' }, version: 0 })
    },
    'rules.restore': id => rules.restore(id),
    'rules.project': id => rules.project(rootOf(id)),
    'rules.saveProject': (id, text, target, expected) => rules.saveProject(rootOf(id), text, target, expected),
    'rules.changeProject': (id, action) => rules.changeProject(rootOf(id), action),
    'storage.preview': () => cleanupPreview(db),
    'storage.clean': async ids => {
      if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string')) throw new Error(t('main:chooseCleanup'))
      const preview = cleanupPreview(db).filter(item => ids.includes(item.sessionId))
      if (!preview.length) return false
      const ok = await confirm.ask({ title: t('main:cleanupTitle'),
        message: t('main:cleanupMessage'),
        details: preview.map(item => `${item.title}: ${item.file} (${formatSize(item.bytes)})`),
        confirmLabel: t('main:deleteFiles'), danger: true })
      if (!ok) return false
      await conversations.closeForCleanup()
      cleanupSessions(db, preview)
      return true
    },
    'projects.list': () => listProjects(db),
    'projects.add': async () => {
      const win = getWindow()
      const opts: Electron.OpenDialogOptions = { title: t('main:openProjectFolder'), properties: ['openDirectory'] }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (r.canceled || r.filePaths.length === 0) return null
      const dir = realpathSync.native(r.filePaths[0])
      return addProject(db, path.basename(dir) || dir, dir)
    },
    'projects.relocate': async id => {
      const opts: Electron.OpenDialogOptions = { title: t('main:relocateFolder'), properties: ['openDirectory'] }
      const win = getWindow()
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      return r.canceled || !r.filePaths[0] ? null : relocateProject(db, id, realpathSync.native(r.filePaths[0]))
    },
    'projects.remove': (id) => removeProject(db, id),
    'projects.touch': (id) => { const p = touchProject(db, id); saveLastProject(db, id); return p },
    // 마지막 프로젝트는 앱의 첫 창만 다시 연다(새 창은 빈 창으로 시작)
    'projects.last': () => registry.restores(caller()) ? lastProject(db) : null,
    'projects.inspect': id => ({ multiProject: isMultiProject(rootOf(id)) }),
    'basic.workspace': scope => scope === 'home' ? ensureHomeWorkspace(db, app.getPath('home')) : ensureWorkspace(db, app.getPath('home')),
    'basic.changeWorkspace': async () => {
      const win = getWindow()
      const opts: Electron.OpenDialogOptions = { title: t('main:basicFolder'), properties: ['openDirectory', 'createDirectory'] }
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (r.canceled || !r.filePaths[0]) return null
      const next = setWorkspace(db, realpathSync.native(r.filePaths[0]), app.getPath('home'))
      settingsChanged('workspace')
      return next
    },
    'basic.lastLead': () => lastLead(db),
    'fs.tree': (projectId, relDir) => { const p = getProject(db, projectId); if (!p) throw new Error(t('ai:projectMissing')); if (p.missing) throw new Error(t('main:folderNotFound', { path: p.path })); return listDir(p.path, relDir) },
    'fs.mentions': (projectId, query) => searchMentions(rootOf(projectId), query),
    'copy.ready': () => {
      const win = editor()
      editorSessions.connect(win.id, (mode, token) => win.webContents.send('copy.prepare', mode, token))
    },
    'copy.state': (dirty, pending) => editorSessions.state(editor().id, dirty === true, pending === true),
    'copy.reply': (token, ok) => {
      const win = editor()
      if (!ok && !win.isVisible()) win.show()
      editorSessions.reply(win.id, token, ok)
    },
    'copy.list': (project, role) => {
      rootOf(project)
      return copies.list(owner(), project, role)
    },
    'copy.begin': header => copies.begin(owner(), header),
    'copy.append': (id, bytes) => copies.append(owner(), id, bytes),
    'copy.commit': id => copies.commit(owner(), id),
    'copy.remove': id => copies.remove(owner(), id),
    'copy.read': (id, offset) => copies.read(owner(), id, offset),
    'fs.resolve': async (projectId, file, checkPreview) => {
      const root = rootOf(projectId)
      const resolved = resolveFile(root, file)
      const stat = realFs.statSync(resolved.absolutePath, { throwIfNoEntry: false })
      const result = { ...resolved, missing: !stat, isDirectory: stat?.isDirectory() ?? false }
      if (!checkPreview || !stat?.isFile()) return result
      try {
        const { format } = await preparePreviewFile(root, resolved.absolutePath, browserFileMime)
        return { ...result, previewFormat: format }
      } catch (error) {
        if (!(error instanceof UnsupportedPreviewError)) throw error
        return result
      }
    },
    'fs.open': async (projectId) => {
      const win = getWindow()
      const opts: Electron.OpenDialogOptions = { title: t('main:openFile'), defaultPath: rootOf(projectId), properties: ['openFile'] }
      const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      return result.canceled || !result.filePaths[0] ? null : resolveFile(rootOf(projectId), result.filePaths[0])
    },
    'fs.read': (projectId, relPath, outside) => readText(rootOf(projectId), relPath, outside === true || outsidePreviewAllowed(projectId, relPath)),
    'fs.readEditor': (projectId, relPath, outside, offset, version) => readEditorChunk(rootOf(projectId), relPath, outside === true, offset, version),
    'fs.write': (projectId, relPath, text, outside, expected) => writeText(rootOf(projectId), relPath, text, outside === true, expected),
    'fs.create': (id, dir, name, isDir) => createEntry(rootOf(id), dir, name, isDir),
    'fs.rename': (id, rel, name) => renameEntry(rootOf(id), rel, name),
    'fs.move': (id, rel, dir) => logOp('files', `move ${rel} -> ${dir}`, () => {
      const root = resolveInside(rootOf(id), '')
      const source = path.resolve(root, rel)
      if (!isInside(root, source) || !toRel(root, source)) throw new Error(t('main:chooseInside'))
      const parent = resolveInside(root, dir)
      const realSource = resolveInside(root, source)
      if (toRel(source, realSource) || lstatSync(source).isSymbolicLink()) throw new Error(t('main:moveLink'))
      if (!statSync(parent).isDirectory()) throw new Error(t('main:moveTargetMissing'))
      const target = path.join(parent, path.basename(realSource))
      if (!toRel(parent, path.dirname(realSource))) return toRel(root, realSource)
      if (isInside(realSource, parent)) throw new Error(t('main:moveIntoSelf'))
      if (lstatSync(target, { throwIfNoEntry: false })) throw new Error(t('main:nameExists'))
      renameSync(realSource, target)
      return toRel(root, target)
    }),
    'fs.showItem': (id, rel, outside) => logOp('files', `showItem ${rel}`, () => {
      const file = resolveInside(rootOf(id), rel, outside === true)
      if (!existsSync(file)) throw new Error(t('main:fileMissing'))
      shell.showItemInFolder(file)
    }),
    'fs.copy': (id, rel, dir) => copyEntry(rootOf(id), rel, dir),
    'fs.trash': (id, rel) => trashEntry(rootOf(id), rel, () => confirm.ask({
      title: t('main:trash'), message: [rel].flat().length > 1 ? `${t('main:trashFiles', { count: [rel].flat().length })}\n${[rel].flat().join('\n')}` : t('main:trashFile', { path: String(rel) }), confirmLabel: t('main:trash')
    }), (file) => shell.trashItem(file)),
    'fs.watch': (projectId) => {
      const win = caller()
      return watchProject(projectId, projectId ? rootOf(projectId) : null, (e) => {
        if (win && !win.isDestroyed()) win.webContents.send(FS_CHANGED_EVENT, e)
      }, String(win?.id ?? 'main'), (e) => {
        if (win && !win.isDestroyed()) win.webContents.send(GIT_CHANGED_EVENT, e)
      })
    },
    // 대화 목록·이름·지우기는 공식 세션 기능으로(PLAN 2장 세션 목록·/resume). 한울 DB에는 대화 표가 없다
    'conversations.rename': (id, title) => conversations.rename(id, title),
    'conversations.setArchived': async (id, archived) => {
      const win = caller()
      if (!win || windows.state(win).mode !== 'advanced') throw new Error(t('main:completeAdvanced'))
      if (typeof archived !== 'boolean') throw new Error(t('main:invalidCompletion'))
      const result = await conversations.setArchived(id, archived)
      chatTabs.update(result)
      return result
    },
    'conversations.delete': async id => {
      const ok = await confirm.ask({ title: t('main:archiveTitle'), message: t('main:archiveMessage'), confirmLabel: t('main:archive'), danger: true })
      if (!ok) return false
      const current = conversations.currentId(id)
      const deleted = await conversations.delete(id)
      if (deleted) { messenger.removeConversation(current); if (current !== id) messenger.removeConversation(id); messengerChanged(); scheduleChanged() }
      return deleted
    },
    'conversations.last': async (projectId) => {
      const started = Date.now()
      log.info('restore', `last conversation start ${projectId}`)
      const last = lastConversation(db, projectId)
      if (!last) { log.info('restore', `last conversation fallback to new chat: none ${Date.now() - started}ms`); return null }
      let found
      try {
        found = conversations.findConversation ? await conversations.findConversation(projectId, last.id)
          : (await conversations.list(projectId)).find(c => c.id === last.id) ?? null
      } catch (e) {
        log.warn('restore', `last conversation lookup failed: ${errMsg(e)}; falling back to list`)
        found = (await conversations.list(projectId)).find(c => c.id === last.id) ?? null
      }
      if (found) log.info('restore', `last conversation done ${found.id} ${Date.now() - started}ms`)
      else { saveLastConversation(db, projectId, null); log.info('restore', `last conversation fallback to new chat: ${last.id} not in official list ${Date.now() - started}ms`) }
      return found
    },
    'conversations.setLast': (projectId, id) => {
      const found = typeof id === 'string' && id ? conversations.leadAccount(id) : undefined
      saveLastConversation(db, projectId, found && typeof id === 'string' ? { id: conversations.currentId(id), accountId: found.id, provider: found.provider } : null)
    },
    'conversations.list': async (projectId, includeArchived) => {
      // 공식 목록이 뒤에서 바뀌면 화면에 다시 읽으라고 알린다(한 번만 붙인다)
      const service = sessionService(db)
      if (!sessionPickerSubscriptions.has(service)) {
        sessionPickerSubscriptions.add(service)
        service.onListChanged?.(account => registry.broadcast(CHAT_EVENT, { conversationId: '', event: { t: 'refresh', accountId: account.id }, version: 0 }))
      }
      return conversations.list(projectId, includeArchived === true && windows.state(caller()).mode === 'advanced')
    },
    'conversations.create': async (projectId, title, provider, model, draftId, accountId) => {
      await windowShown
      startChecks()
      await conversations.checkModel(provider, model, accountId === undefined ? undefined : conversations.accountForLead(provider, accountId))
      const created = conversations.create(projectId, title, provider, model, typeof draftId === 'string' ? draftId : undefined, accountId)
      saveLastLead(db, provider, model)
      return created
    },
    'draft.prestart': async (projectId, provider, model, accountId) => {
      const win = caller()
      const mini = win && windows.state(win).mode !== 'advanced' ? win : null
      const check = async () => {
        await windowShown
        startChecks()
        await conversations.checkModel(provider, model, accountId === undefined ? undefined : conversations.accountForLead(provider, accountId))
        rootOf(projectId)
      }
      if (!mini) {
        await check()
        return conversations.prestart(projectId, provider, model, accountId)
      }
      const scope = `mini:${mini.id}`, key = JSON.stringify([projectId, provider, model, accountId])
      const pending = miniPrestartRequests.get(mini)
      if (pending?.key === key) return pending.result
      if (!miniPrestartWindows.has(mini)) {
        miniPrestartWindows.add(mini)
        mini.once('closed', () => { void conversations.stopPrestartScope(scope).catch(e => log.warn('conversation', `mini prestart close: ${errMsg(e)}`)) })
      }
      const result = check().then(() => {
        if (mini.isDestroyed() || miniPrestartRequests.get(mini)?.result !== result) throw new Error(t('main:prestartChanged'))
        return conversations.prestart(projectId, provider, model, accountId, scope)
      }).finally(() => { if (miniPrestartRequests.get(mini)?.result === result) miniPrestartRequests.delete(mini) })
      miniPrestartRequests.set(mini, { key, result })
      return result
    },
    'draft.stop': draftId => conversations.stopPrestart(draftId),
    'team.status': async withInfo => {
      await windowShown
      const rows = (await accounts.list(conversations.status())).filter(row => row.installed && row.login === 'ok')
      const members = await Promise.all(rows.map(async row => {
        const [info, usage] = await Promise.all([
          !withInfo || conversations.status().some(s => s.checking) ? null : accounts.loginInfo(row.account.id).catch(() => null),
          accounts.usage(row.account.id).catch(() => null)
        ])
        return { accountId: row.account.id, provider: row.account.provider, name: row.account.name, isDefault: row.isDefault, model: row.account.workerModel,
          ...(info?.email ? { email: info.email } : {}), ...(info?.plan ? { plan: info.plan } : {}), usage }
      }))
      const excluded = accounts.teamExcludedIds()
      return members.map(member => {
        const { activity, status } = teamActivity(member.accountId)
        return { ...member, teamExcluded: excluded.has(member.accountId), activity: status, workActivity: activity }
      })
    },
    'team.mode': async target => {
      await windowShown
      const { conversationId, accountId, provider } = target ?? {}
      if (conversationId) {
        try { return await conversations.orchestra.teamMode(conversationId) }
        catch (e) { log.info('orchestra', `team mode ${conversationId}: ${errMsg(e)}, using lead account`) }
      }
      const leadId = accountId ?? (provider ? defaultAccount(db, provider).id : undefined)
      if (!leadId) return { solo: false, reasons: [], keep: false, stoppedByUsage: false, teammateStopPercent: readWorkerRules(app.getPath('userData')).teammateStopPercent, autoExcluded: {} }
      return conversations.orchestra.teamMode(conversationId ?? `draft:${leadId}`, leadId)
    },
    'team.chooseLimit': (id, choice) => conversations.orchestra.chooseLimit(id, choice),
    'team.setKeep': (id, keep) => conversations.orchestra.setKeepTeam(id, keep),
    'ai.models': provider => conversations.models(provider),
    'ai.status': () => conversations.status(),
    'chat.leadTransitions': () => conversations.leadTransitions(),
    'chat.snapshot': async (id, recheckHistory) => {
      const snapshot = await reads.read(() => conversations.refreshForView(id, recheckHistory === true))
      if (reads.closing) return snapshot
      void windowShown.then(() => !reads.closing && snapshot.account ? conversations.readyForChat(snapshot.account.provider, snapshot.account) : undefined).then(() => {
        if (reads.closing || !snapshot.account) return
        conversations.warm(id)
        if (restartMessage?.conversationId !== id) return
        const { text } = restartMessage
        restartMessage = undefined
        return conversations.sendAfterRestart(id, text)
      }).catch(e => log.warn('conversation', String(e)))
      return snapshot
    },
    'worker.view': (id, action) => conversations.orchestra.workerView(id, action),
    'worker.history': (id, taskId) => conversations.orchestra.workerHistory(id, taskId),
    'chat.subagentTranscript': async (subscription, request) => {
      const win = caller()
      if (!win || typeof subscription !== 'string' || !/^[0-9a-f-]{36}$/i.test(subscription)) return
      const sender = win.webContents
      let watches = subagentWatches.get(sender)
      watches?.get(subscription)?.()
      watches?.delete(subscription)
      if (!request) return

      const id = conversations.currentId(request.conversationId)
      const project = conversations.projectOf(id)
      if (!project) throw new Error(t('ai:chatMissing'))
      const snapshot = conversations.snapshot(id)
      if (!watches) {
        watches = new Map()
        subagentWatches.set(sender, watches)
        const owned = watches
        const close = () => { for (const stop of owned.values()) stop(); owned.clear() }
        sender.once('destroyed', close)
        sender.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => { if (isMainFrame && !isSameDocument) close() })
      }
      let cancelled = false
      const cancel = () => { cancelled = true }
      watches.set(subscription, cancel)
      const source = request.workerTaskId
        ? (await conversations.orchestra.workerHistory(id, request.workerTaskId)).messages ?? []
        : snapshot.messages
      if (cancelled || sender.isDestroyed()) return
      watches.delete(subscription)
      const message = source.find(item => item.id === request.messageId)
      if (!message?.provider || !message.activity) throw new Error(t('main:subagentTaskMissing'))
      const sessionId = message.sessionId ?? snapshot.sessionId
      const savedAccount = message.accountId ? accounts.get(message.accountId) : undefined
      const location = snapshot.messages.flatMap(item => item.handoff ?? [])
        .find(item => item.provider === message.provider && item.sessionId === sessionId &&
          (!savedAccount || path.resolve(item.home) === path.resolve(savedAccount.home)))
      const account = savedAccount ?? (location && accountForHome(db, message.provider, location.home))
      const cwd = location?.cwd || rootOf(project)
      const state = request.agentThreadId ? message.activity.agentStates?.[request.agentThreadId] : undefined
      const live = request.live === true && (state ? state === 'started' : message.activity.status === 'running' || message.activity.status === 'inProgress')
      const send: Parameters<typeof watchCodexSubagentTranscript>[2] = update => {
        if (!sender.isDestroyed()) sender.send(SUBAGENT_TRANSCRIPT_EVENT, { subscription, ...update })
      }
      if (message.provider === 'codex' && account?.provider === 'codex') {
        const threadId = request.agentThreadId
        if (!threadId || !(message.activity.taskId === threadId || message.activity.agentThreadIds?.includes(threadId)))
          throw new Error(t('main:subagentThreadMissing'))
        watches.set(subscription, watchCodexSubagentTranscript(async () =>
          parseCodexTurns(await adapters.codex.readSubagent(account, threadId), account.id, cwd), live, send))
      } else if (message.provider === 'claude' && account?.provider === 'claude' && sessionId && message.activity.taskId && !request.workerTaskId) {
        watches.set(subscription, watchSubagentTranscript(account, cwd, sessionId, message.activity.taskId, live, send))
      } else throw new Error(t('main:subagentSessionMissing'))
    },
    'attachments.paths': paths => {
      if (!Array.isArray(paths) || paths.length > 20) throw new Error(t('main:attachmentLimit'))
      const items = paths.map(fileAttachment); checkLimits(items)
      return items.map(a => a.kind === 'image' ? { ...a, thumbnail: nativeImage.createFromBuffer(readFileSync(a.path)).resize({ width: 80, height: 80 }).toDataURL() } : a)
    },
    'attachments.paste': dataUrl => {
      const bytes = pasteBytes(dataUrl)
      const image = nativeImage.createFromBuffer(bytes)
      if (image.isEmpty()) throw new Error(t('main:imageUnreadable'))
      return { path: '', name: t('ai:pastedImage'), kind: 'image', size: bytes.length, dataUrl, thumbnail: image.resize({ width: 80, height: 80 }).toDataURL() }
    },
    'chat.send': async (id, text, attachments, invert, choice, ideContext) => {
      await windowShown; startChecks()
      return conversations.sendFromComposer(id, text, attachments, invert, choice, ideContext)
    },
    'chat.muteLeadUsage': id => conversations.muteLeadUsage(id),
    'chat.backgroundOutput': (id, taskId, opening) => conversations.backgroundOutput(id, taskId, opening),
    'chat.permissionMode': id => conversations.readPermissionMode(id),
    'chat.setPermissionMode': (id, mode) => conversations.setPermissionMode(id, mode),
    'settings.codexFollowUp': mode => conversations.followUpSettings(mode),
    'settings.codexRemote': enabled => {
      if (enabled !== undefined && typeof enabled !== 'boolean') throw new Error(t('main:invalidRemote'))
      return codexConnections.update(defaultAccount(db, 'codex'), enabled)
    },
    'chat.followup': (id, text, attachments, invert) => conversations.followup(id, text, attachments, invert),
    'chat.queueFollowup': (id, text, attachments) => conversations.queueFollowup(id, text, attachments),
    'chat.cancelFollowup': (id, itemId, edit, sessionId) => conversations.cancelFollowup(id, itemId, edit, sessionId),
    'chat.sendNow': (id, itemId, sessionId) => conversations.sendNow(id, itemId, sessionId),
    'chat.resumeFollowups': id => conversations.resumeFollowups(id),
    'chat.cancel': id => conversations.cancel(id),
    'chat.rewindPreview': (id, messageId) => conversations.rewindPreview(id, messageId),
    'chat.rewind': (id, messageId, mode) => conversations.rewind(id, messageId, mode),
    'chat.setModel': (id, model) => conversations.setModel(id, model),
    'chat.switchLead': (id, provider, model, accountId, waitForSwitch) => conversations.switchLead(id, provider, model, accountId, waitForSwitch === true),
    'settings.alwaysAllowAddons': alwaysAllowAddons,
    'settings.setAlwaysAllowAddons': enabled => setAlwaysAllowAddons(enabled === true),
    'settings.notifications': () => getNotificationsEnabled(db),
    'settings.setNotifications': enabled => setNotificationsEnabled(db, enabled === true),
    'follow.activeLead': projectId => {
      const win = caller()
      return win && registry.projectOf(win) === projectId && windows.state(win).mode === 'advanced' ? conversations.activeLead(projectId) : null
    },
    // Legacy migration source for projects without saved activity settings.
    'settings.follow': () => (readSetting(db, 'follow') ?? 'on') === 'on',
    'settings.shortcuts': keys => {
      if (keys) {
        shortcutKeys = saveShortcutKeys(db, keys)
        console.info(`[설정] 단축키 바꿈: ${Object.keys(shortcutKeys).join(', ') || '모두 기본값'}`)
        for (const win of BrowserWindow.getAllWindows()) win.webContents.send(BROWSER_EVENT, { type: 'shortcutKeys', keys: shortcutKeys } satisfies BrowserEvent)
      }
      return shortcutKeys
    },
    'settings.language': () => languagePacks.view(),
    'settings.setLanguage': setting => languagePacks.setLanguage(setting),
    'settings.createLanguagePack': code => languagePacks.createTemplate(code),
    'settings.addLanguagePack': () => languagePacks.add(),
    'settings.removeLanguagePack': code => languagePacks.remove(code),
    'app.restart': () => opener.restart(),
    'settings.theme': () => display.theme(),
    'settings.setTheme': theme => display.setTheme(theme),
    'settings.themeConfig': config => display.themeConfig(config),
    'settings.zoom': action => display.zoom(action),
    'settings.display': prefs => display.display(prefs),
    'window.takeOpenPaths': () => {
      const win = caller()
      const list = win ? takeOpenPaths(win.id) : []
      if (list.length) log.info('window', `open paths taken by window ${win!.id}: ${list.map(r => r.kind).join(',')}`)
      return list
    },
    'settings.fonts': fonts => {
      if (fonts === undefined) {
        try { return normalizeFonts(JSON.parse(readSetting(db, FONTS_SETTING_KEY) ?? '{}')) } catch (e) {
          console.error(`[설정] 글꼴 읽기 오류: ${errMsg(e)}`)
          return {}
        }
      }
      const next = normalizeFonts(fonts)
      saveSetting(db, FONTS_SETTING_KEY, JSON.stringify(next))
      settingsChanged('fonts')
      console.info(`[설정] 글꼴 바꿈: 화면=${next.ui ?? '기본'} 코드=${next.mono ?? '기본'} 채팅=${next.chatSize ?? '기본'} 코드 크기=${next.codeSize ?? '기본'}`)
      return next
    },
    'result.sentFile': async (id, messageId, file, action, taskId) => {
      const message = taskId
        ? (await conversations.orchestra.workerHistory(id, taskId)).messages?.find(message => message.id === messageId)
        : conversations.sentFileMessage(id, messageId)
      if (action === 'image' && message?.role === 'user') {
        const roots = db.prepare('SELECT directory FROM attachment_roots WHERE session_id=?')
          .all(conversations.currentId(id)) as { directory: string }[]
        return readAttachmentImage(app.getPath('userData'), roots.map(root => root.directory), message, file)
      }
      return results.sentFile(id, message && presentationFiles(message), file, action)
    },
    'result.open': (id, file) => results.open(id, file),
    'result.saveAs': (id, file) => results.saveAs(id, file),
    'result.show': (id, file) => results.show(id, file),
    'editor.files': files => {
      if (!Array.isArray(files) || !files.every(f => f && typeof f.projectId === 'string' && typeof f.path === 'string' && typeof f.dirty === 'boolean')) throw new Error(t('main:invalidOpenFiles'))
      editorFiles.set(caller()?.id ?? 0, files.map(f => ({ path: path.resolve(rootOf(f.projectId), f.path), dirty: f.dirty })))
      applyEditorFiles()
    },
    'terminal.open': (projectId, cols, rows) => terminalService.openShell(projectId, cols, rows, caller()?.id),
    'projectTasks.list': id => projectTasks.list(id),
    'projectTasks.setBuild': (id, task) => projectTasks.setBuild(id, task),
    'projectTasks.run': (id, task, setBuild) => projectTasks.run(id, task, caller()!.id, setBuild === true),
    'projectTasks.stop': id => projectTasks.stop(id, caller()!.id),
    'terminal.write': (id, data) => terminals.write(id, data),
    'terminal.resize': (id, cols, rows) => terminals.resize(id, cols, rows),
    'terminal.close': id => terminals.close(id),
    'browser.followFrame': id => browsers.followFrame(caller()!.webContents, id),
    'browser.external': async url => {
      try { await openOutside(url, shell) } catch (e) { log.error('browser', `external ${String(e)}`); throw e }
    },
    'browser.devTools': (pageId, hostId) => browsers.devTools(caller()!.webContents, pageId, hostId),
    'browser.file': (id, file, outside) => inspectBrowserFile(resolveInside(rootOf(id), file, outside)),
    'browser.previewFile': (id, file) => browsers.local.open(getWindow()!.webContents, rootOf(id), file, outsidePreviewAllowed(id, file)),
    'browser.preparePreview': (id, file) => {
      const win = caller()
      if (!win) throw new Error(t('main:windowMissing'))
      return preparePreview(win, id, /^file:/i.test(file) ? fileURLToPath(file) : file)
    },
    'browser.resultOpened': (requestId, tabId) => {
      const win = caller()
      if (win) browsers.resultOpened(win.webContents, windows.state(win).mode === 'advanced' ? registry.projectOf(win) : null, requestId, tabId)
    },
    'browser.tabReady': (requestId, place) => {
      const win = caller()
      if (win) browsers.tabReady(win.webContents, requestId, place)
    },
    'browser.stopAi': id => aiBrowser.stop(id),
    'browser.bookmarks': change => {
      if (change === undefined) return bookmarks.list()
      const items = bookmarks.change(change)
      log.info('browser', `bookmarks ${change.action} count=${items.length}`)
      registry.broadcast(BROWSER_EVENT, { type: 'bookmarks', items } satisfies BrowserEvent)
      return items
    },
    'browser.sites': remove => typeof remove === 'string' ? siteAccess.remove(remove) : siteAccess.list(),
    'browser.siteDefault': value => value === 'ask' || value === 'allow' ? siteAccess.setSiteDefault(value) : siteAccess.siteDefault(),
    'browser.previewHtml': source => {
      const win = caller()
      if (!win || typeof source !== 'string') throw new Error(t('main:invalidHtml'))
      return browsers.local.openHtml(win.webContents, source)
    },
    'browser.closePreview': url => { const win = getWindow(); if (win) browsers.local.close(win.webContents, url) },
    'browser.previewAffected': (url, paths) => {
      const win = getWindow()
      return !!win && browsers.local.affected(win.webContents, url, paths)
    },
    'browser.previewImage': async (id, file) => {
      const resolved = resolveInside(rootOf(id), file)
      const stat = statSync(resolved)
      if (!stat.isFile() || stat.size > 10 * 1024 * 1024) throw new Error(t('main:imageSize'))
      const response = await net.fetch(pathToFileURL(resolved).href)
      const mime = response.headers.get('content-type')?.split(';')[0] ?? ''
      if (!response.ok || !/^image\/[a-z0-9.+-]+$/i.test(mime)) {
        await response.body?.cancel()
        throw new Error(t('main:imageUnavailable'))
      }
      return `data:${mime};base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`
    },
    'workspace.state': (id, recovered) => readWorkspace(db, id, rootOf(id), new Set(recovered)),
    'workspace.setState': (id, state) => { rootOf(id); saveWorkspace(db, id, state) },
    'terminal.layout': () => getTerminalLayout(db),
    'terminal.setLayout': layout => setTerminalLayout(db, layout),
    'cli.open': (request, cols, rows) => terminalService.openCli(request, cols, rows, caller()?.id),
    'cli.state': id => terminalService.cliState(id),
    'permission.current': () => permissions.current(caller()?.id),
    'permission.tabs': () => tabPermissions.state(caller()),
    'permission.answer': (id, answer) => {
      const win = caller()
      if (!win) return
      if (tabPermissions.state(win).request?.id === id || permissions.current(win.id)?.id === id) permissions.answer(id, answer)
    },
    'confirm.answer': (id, ok, always) => confirm.answer(id, ok, always),
    'sdk.status': () => sdkStatus(),
    'sdk.install': async () => { await ensureSdk(); return sdkStatus() }
  }

  for (const channel of Object.keys(handlers) as IpcChannel[]) {
    const fn = handlers[channel] as (...a: unknown[]) => unknown
    ipcMain.handle(channel, (e, ...args: unknown[]): Promise<IpcResult<unknown>> => callers.run(registry.fromSender(e.sender), async (): Promise<IpcResult<unknown>> => {
      const t0 = performance.now()
      const quiet = QUIET.includes(channel)
      const desc = ipcDescription(channel, args)
      if (!quiet) log.info('ipc', `${desc} start`)
      try {
        const data = await fn(...args)
        if (!quiet) log.info('ipc', `${desc} done ${Math.round(performance.now() - t0)}ms`)
        return { ok: true, data }
      } catch (e) {
        log.error('ipc', `${desc} error ${Math.round(performance.now() - t0)}ms: ${errMsg(e)}`)
        return { ok: false, error: errMsg(e), ...(e instanceof PathEscapeError ? { outsidePath: e.absolutePath } : {}) }
      }
    }))
  }
  log.info('ipc', `registered ${Object.keys(handlers).length} channels`)
  log.info('ipc', 'chat IPC registered: chat.snapshot, chat.send, chat.cancel, permission.answer')
  log.info('ipc', 'stage 3 IPC registered: accounts, rules, storage')
  return { reads, conversations, permissions, clones, terminals, mcp, codexPlugins, codexConnections, scheduleScheduler, startBackground, windowReset, unreadTotal: () => messenger.unreadTotal() }
}
