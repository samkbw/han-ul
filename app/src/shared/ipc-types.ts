export type AddonRunEvent = {
  conversationId: string; projectId: string; runId: string; id: string; name: string
  result?: import('./addons').AddonRunResult
}

import { t } from './i18n'
import { formatNumber } from './i18n/format'
import type { ThemeName } from './theme'
import type { ShortcutId, ShortcutKeys } from './shortcuts'
import type { CodexPluginAction, CodexPluginsScreen, CodexPluginsChanged } from './codexPlugins'
import type { PluginsScreen, PluginAction, ModSnapshot, ModRender, ModAction } from './claudePlugins'
import type { WorkspaceState } from '../renderer/src/workspace/types'
// 화면(renderer) ↔ 본체(main) 사이의 채널과 타입. 두 쪽이 같이 쓴다.
import type { Account, AiEvent, PermissionRequest, Provider, TranscriptActivity } from '../main/adapters/types'
import type { ChatPermissionState, ContextUsage, Usage } from '../main/adapters/types'
export { FS_CHANGED_EVENT, GIT_CHANGED_EVENT, WINDOW_FRAME_EVENT, WINDOW_STATE_EVENT, SETTINGS_CHANGED_EVENT, OPEN_PATHS_EVENT, DISPLAY_LANGUAGE_CHANNEL, WINDOW_ASSIGNMENT_CHANNEL, WINDOW_RENDERED_CHANNEL, CHAT_EVENT, SUBAGENT_TRANSCRIPT_EVENT, PERMISSION_EVENT, TAB_PERMISSION_EVENT, CONFIRM_EVENT, OPEN_CONVERSATION_EVENT, GIT_CLONE_EVENT, TERMINAL_EVENT, BROWSER_EVENT } from './channels'
export type { Usage }
export type { TranscriptActivity }
/** One file payload from an official tool result. */
export interface ActivityDiff { path: string; text: string; format: 'patch' | 'added' | 'deleted' }
export type GitBranch = { name?: string; detached?: boolean; unborn?: boolean; upstream?: string; ahead?: number; behind?: number; gone?: boolean }
export type GitStatusResult = { branch?: GitBranch; marks: [path: string, status: string][]; renames?: [path: string, original: string][] }
export type GitFileAction = 'stage' | 'unstage' | 'revert'
export type GitOperation = { action: GitFileAction; paths: string[] } | { action: 'commit'; message: string } | { action: 'sync' }
export type GitDiffRequest = { repo: string; path: string; staged: boolean; indexOnly?: boolean }
export function gitDiffLabel(request: GitDiffRequest): string {
  if (request.staged) return request.indexOnly ? t('main:headIndex') : t('main:headWorktree')
  return t('main:indexWorktree')
}
export type GitDiffResult = { original: string; modified: string }
export type GitFileSummary = { path: string; status: 'A' | 'M' | 'D'; added?: number; deleted?: number }
declare module '../main/adapters/types' {
  interface TranscriptActivity { diffs?: ActivityDiff[]; output?: unknown }
}
export type { ContextUsage } from '../main/adapters/types'
export type { ChatPermissionState } from '../main/adapters/types'
import type { FollowupSnapshot } from '../main/conversation/followups'
export type { FollowupSnapshot }
import type { MergeChoice, RuleAction, RuleTarget, RuleTexts, Rules } from '../main/rules'
import type { WorkerRules, WorkerRulesContent } from '../main/orchestra/workerRules'
import type { UsageRules } from '../main/rules/usageSection'
import type { UsageReview } from '../main/rules/usageReview'
import type { CleanupItem } from '../main/store/cleanup'
export type { Provider, Account, AiEvent }
export interface PermissionPopup extends PermissionRequest { warning?: string }
export function permissionRequester(request: Pick<PermissionRequest, 'accountId' | 'accountName' | 'taskTitle'>): string {
  const account = request.accountName ?? request.accountId
  return request.taskTitle === undefined ? t('notify:leadAccount', { account }) : t('notify:workerAccount', { account, task: request.taskTitle })
}
export interface TabPermissionState {
  waiting: string[]
  conversationId: string | null
  request: PermissionPopup | null
}
/** 한 턴에서 AI가 만들거나 고친 파일. path: 프로젝트 안이면 상대 경로('/'), 밖이면 절대 경로 */
export interface ResultFile { path: string; change: 'create' | 'edit' | 'delete' }
export interface Attachment { path: string; name: string; kind: 'file' | 'folder' | 'image'; size: number; thumbnail?: string; dataUrl?: string; outside?: boolean }
export interface Message { sessionId?: string; id: string; role: 'user' | 'lead' | 'worker' | 'system' | 'activity'; kind: 'lead_change' | 'task_dispatch' | 'task_result' | 'task_question' | null; taskTitle?: string; text: string; accountId: string | null; provider: Provider | null; createdAt: number; files?: ResultFile[]; attachments?: Attachment[]
  /** 맡긴 일 결과 메시지의 작업 번호(한울이 보낸 결과 머리글에서) */
  taskId?: string
  activity?: TranscriptActivity
  elapsedMs?: number
  /** Codex agentMessage의 공식 phase */
  phase?: string
  /** 끝난 Codex 턴의 공식 상태. 그 턴의 마지막 항목에만 붙는다(elapsedMs와 같은 자리) */
  turnStatus?: string
  /** 이 메시지가 담고 있는 공식 기록 ID들(Claude 기록 uuid, Codex 항목 id·clientId). 진행 중 항목을 공식 기록으로 바꿀 때 쓴다 */
  sourceIds?: string[]
  /** 리드 바꾸기 구분선: 새 리드 첫 입력이 가리키는 직전 리드 세션(공식 기록을 따라 읽는다) */
  handoff?: { provider: Provider; sessionId: string; home: string; cwd: string; path?: string }[] }
export function applyEchoMessages(messages: Message[], echoed: Message[], beforeId?: string): Message[] {
  if (!echoed.length) return messages
  const next = messages.slice()
  for (const message of echoed) {
    const index = next.findIndex(item => item.id === message.id)
    const before = beforeId ? next.findIndex(item => item.id === beforeId) : -1
    if (index < 0) next.splice(before < 0 ? next.length : before, 0, message)
    else next[index] = { ...next[index], ...message }
  }
  return next
}

export type TranscriptEvent = Extract<AiEvent, { t: 'text' | 'reply' | 'activity' | 'toolOutput' }>

const OUTPUT_LIMIT = 20_000
const OUTPUT_TRUNCATED = '[output truncated]\n'
/** Codex 데스크톱 앱 26.1218.6710.0과 같은 실시간 출력 버퍼: 최근 20,000자만 두고, 앞을 버렸으면 맨 앞에 표시한다 */
export function appendCommandOutput(current: string, delta: string): string {
  const cut = current.startsWith(OUTPUT_TRUNCATED)
  const text = (cut ? current.slice(OUTPUT_TRUNCATED.length) : current) + delta
  return (cut || text.length > OUTPUT_LIMIT || delta.length >= OUTPUT_LIMIT ? OUTPUT_TRUNCATED : '') + text.slice(-OUTPUT_LIMIT)
}

export interface ToolTitles { title?: string; invoking?: string; invoked?: string }

/** Apply official items in arrival order and update existing rows by ID. */
export function applyTranscriptEvent(messages: Message[], event: TranscriptEvent,
    accountId: string | null, provider: Provider | null, createdAt = Date.now()): Message[] {
  if (event.t === 'text' && messages.some(message => message.sourceIds?.includes(event.id) && message.id !== event.id)) return messages
  const target = messages.findIndex(message => message.id === event.id ||
    (event.t === 'reply' && message.id === event.replaces))
  const old = messages[target]
  if (event.t === 'toolOutput') {
    if (!old?.activity) return messages
    const output = event.append ? appendCommandOutput(typeof old.activity.output === 'string' ? old.activity.output : '', event.text) : event.text
    return messages.with(target, { ...old, activity: { ...old.activity, output } })
  }
  const message: Message = { ...old, id: event.id, role: event.t === 'activity' ? 'activity' : 'lead', kind: null, accountId, provider,
    createdAt: old?.createdAt ?? createdAt,
    text: event.t === 'activity' ? '' : event.t === 'text' ? (old?.text ?? '') + event.delta : event.text,
    ...(event.t === 'activity' ? { activity: { ...old?.activity, ...event.activity } } : event.phase ? { phase: event.phase } : {}),
    ...(event.t === 'reply' && event.replaces ? { sourceIds: [event.replaces] } : {}) }
  // 시작 시각은 실행 중인 명령에만 쓴다(끝난 항목은 다시 연 기록과 같은 모양)
  if (message.activity?.startedAtMs !== undefined && message.activity.status !== 'inProgress') {
    const { startedAtMs: _startedAtMs, ...activity } = message.activity
    message.activity = activity
  }
  if (target < 0) return [...messages, message]
  const next = messages.slice()
  next[target] = message
  return next
}

// Insert live-only rows before the next matching official item, without changing official order.
export function mergeTranscript(history: Message[], live: Message[]): Message[] {
  if (!live.length) return history
  const official = new Map<string, Message>()
  for (const message of history) {
    official.set(message.id, message)
    for (const source of message.sourceIds ?? []) official.set(source, message)
  }
  const before = new Map<Message, Message[]>()
  const liveSubagents = new Map<Message, TranscriptActivity>()
  let pending: Message[] = []
  for (const item of live) {
    const match = official.get(item.id) ?? item.sourceIds?.map(id => official.get(id)).find(Boolean)
    if (match?.provider === 'claude' && match.activity && item.activity?.taskId &&
        match.accountId === item.accountId && (!item.sessionId || !match.sessionId || item.sessionId === match.sessionId) &&
        (!match.activity.taskId || match.activity.taskId === item.activity.taskId))
      liveSubagents.set(match, { ...match.activity, taskId: item.activity.taskId, status: match.activity.status ?? item.activity.status })
    if (!match) pending.push(item)
    else if (pending.length) {
      before.set(match, [...(before.get(match) ?? []), ...pending])
      pending = []
    }
  }
  return [...history.flatMap(item => {
    const activity = liveSubagents.get(item)
    return [...(before.get(item) ?? []), activity ? { ...item, activity } : item]
  }), ...pending]
}

/** thinking: 이번 턴에 AI가 알려 준 생각 내용(답이 아님, 저장하지 않음) */
export interface CodexIdeContext {
  activeFile?: { path: string; selectedText?: string }
  openTabs: { path: string; label: string }[]
}
export type RestoredInput = { text: string; attachments: Attachment[] }
export function restoreInputText(text: string, current: string): string {
  if (!text) return current
  return !current.trim() || current.trim() === text.trim() ? text : `${text}\n${current}`
}
export function restoreInputAttachments(items: Attachment[], current: Attachment[]): Attachment[] {
  const seen = new Set<string>()
  return [...items, ...current].filter(item => {
    const key = item.path || item.dataUrl
    if (!key) return true
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
export type SendNowState = 'ready' | 'blocked' | 'sending'
export function claudeSendNowLabel(count: number, last: boolean, state?: SendNowState) {
  if (!last || !state) return
  return count > 1 ? t('main:sendAll') : t('main:sendNow')
}
export type ClaudePendingInput = { pendingSends: string[]; sendNow?: SendNowState; queuedInputs?: { id: string; index: number; images: number }[]; pendingSendReason?: 'background-turn' | 'compacting' }
export type BackgroundOutput = { text: string; truncated?: boolean; missing?: boolean }
export type WorkActivity = { preparing?: boolean; lead?: boolean; worker?: boolean; subagents?: number; background?: number; backgroundTexts?: string[]; backgroundIds?: string[]; stopping?: boolean; stopFailed?: boolean }
export function combineWorkActivity(items: Iterable<WorkActivity>): WorkActivity {
  const combined: WorkActivity = {}
  for (const { preparing, lead, worker, subagents, background, backgroundTexts, backgroundIds, stopping, stopFailed } of items) {
    if (stopping) combined.stopping = true
    if (stopFailed) combined.stopFailed = true
    if (preparing) combined.preparing = true
    if (lead) combined.lead = true
    if (worker) combined.worker = true
    if (subagents) combined.subagents = (combined.subagents ?? 0) + subagents
    if (background) combined.background = (combined.background ?? 0) + background
    if (backgroundIds?.length) (combined.backgroundIds ??= []).push(...backgroundIds)
    if (backgroundTexts?.length) (combined.backgroundTexts ??= []).push(...backgroundTexts)
  }
  return combined
}
export function workActivityLabel({ preparing, lead, worker, subagents, background, stopping, stopFailed }: WorkActivity = {}): string | undefined {
  if (stopFailed) return t('chat:stopFailed')
  if (stopping) return t('chat:stopping')
  if (subagents && background) return t('main:agentsAndBackground', { agents: formatNumber(subagents), tasks: formatNumber(background) })
  if (background) return t('main:background', { count: background })
  const turn = lead ? t('main:leadWorking') : preparing ? t('main:preparing') : worker ? t('main:teamWorking') : undefined
  if (!subagents) return turn
  return turn ? t('main:withAgents', { status: turn, count: subagents }) : t('main:agentsWorking', { count: subagents })
}
export type WorkActivityEvent = { t: 'workActivity'; activity: WorkActivity }
export interface ChatSnapshot extends Partial<ClaudePendingInput> { leadSwitching?: boolean; ideContextAvailable?: boolean; followUp?: import('./codexFollowups').FollowUpSettings; remoteControl?: import('./remoteControl').RemoteControlState; remoteControlAvailable?: boolean; sessionId?: string | null; awaitingFirstUserEcho?: boolean; startedAt?: number; messages: Message[]; /** 지금 턴이 답하는 사용자 메시지의 공식 ID(진행 카드 자리) */ requestId?: string; followups?: FollowupSnapshot; account: Account | null; model: string; effort?: string; context?: ContextUsage; suggestion?: string; switching: boolean; active: boolean; workActivity?: WorkActivity; thinking?: string; progress: string; version: number }
export interface WorkerViewTask {
  id: string
  title: string
  provider?: Provider
  accountName?: string
  model?: string
  status: 'running' | 'question' | 'done' | 'error' | 'cancelled' | 'stopped'
  startedAt: number
  endedAt?: number
  waitingPermission: boolean
  workActivity?: WorkActivity
}
export interface WorkerTabState { open: string[]; selected: string | null; preview: string | null }
export type WorkerTabAction = { type: 'open' | 'close' | 'pin' | 'unpin'; taskId: string } | { type: 'lead' }
export interface WorkerViewState { tabs: WorkerTabState; tasks: WorkerViewTask[] }
export interface WorkerHistory { messages: Message[] | null; files: string[]; result?: { text: string; files?: ResultFile[] } }
export interface LeadTransition {
  from: Provider
  to: Provider
  startedAt: number
}
export type LeadTransitionEvent =
  | { t: 'leadTransition'; phase: 'started'; transition: LeadTransition }
  | { t: 'leadTransition'; phase: 'moved'; to: string }
  | { t: 'leadTransition'; phase: 'completed' | 'failed' }

export interface ConversationTitleEvent { t: 'titleChanged'; title: string; accountId: string }
export interface ChatEvent {
  /** ready: 미리 띄운 대화 AI가 준비됨(conversationId = draftId) */
  conversationId: string; event: AiEvent | ConversationTitleEvent | { t: 'statusChanged'; status: ProviderStatus } | { t: 'firstRunDone' } | { t: 'idle'; status?: 'done' | 'error' | 'stopped' | 'question' } | { t: 'refresh'; accountId?: string } | { t: 'accountsChanged'; accountId: string } | { t: 'task'; status: 'running' } | { t: 'ready'; ok: boolean; message?: string }
    /** 대화 번호(= 리드 세션 id)가 바뀜: AI가 새 세션 번호를 줬거나(첫 턴·/clear·리드 바꾸기) 아직 번호가 없던 새 대화가 번호를 받음 */
    | { t: 'rekeyed'; from: string; to: string; accountId: string; provider: Provider; handoff?: true }
    | { t: 'cliResumed'; terminalId: string; conversation: Conversation }
    | { t: 'workerPermission' }
    | { t: 'pendingInput' }
    /** 보내기 전에 멈춘 글: 입력칸으로 되돌린다 */
    | { t: 'unsent'; text: string; attachments: Attachment[] }
    | { t: 'turnState'; active: boolean }
    | LeadTransitionEvent
    | WorkActivityEvent
    | { t: 'teamActivity'; accountId: string; status: TeamActivity; activity: WorkActivity }
    | { t: 'teamModeChanged'; mode: TeamModeInfo }
    | { t: 'codexRemoteChanged'; state: import('./remoteControl').CodexRemoteSettings }; version: number
  startedAt?: number; requestId?: string; taskId?: string; taskTitle?: string; accountName?: string; workerModel?: string; provider?: Provider; awaitingFirstUserEcho?: boolean
  leadSwitching?: boolean
  claudePendingInput?: ClaudePendingInput
  projectId?: string
  /** 프로젝트 안의 파일 이벤트에 붙는 프로젝트 상대 경로 */
  projectFile?: string
}
/** Claude 공식 RewindFilesResult(rewindFiles) 그대로 */
export interface RewindFilesResult { canRewind: boolean; error?: string; filesChanged?: string[]; insertions?: number; deletions?: number; skippedLinks?: number }
/** 되돌리기 고르기(VS Code 확장과 같음): both = 코드와 대화, conversation = 대화만(분기), code = 코드만 */
export type RewindMode = 'both' | 'conversation' | 'code'
/** 코드 되돌리기 미리 보기(dryRun). supported=false: 공식 기능이 없어 숨긴다 */
export type RewindPreview = { supported: false } | ({ supported: true } & RewindFilesResult)
/**
 * 되돌린 결과. unsupported: 그 공식 기능이 없어 하지 못함(화면에서 숨긴다).
 * conversation: 분기한 새 대화(첫 메시지라 앞이 없으면 null: 새 대화로). prompt: 입력창에 다시 넣을 그 메시지 글
 */
export interface RewindOutcome { unsupported?: 'code' | 'conversation'; codeRewound: boolean; conversation: Conversation | null; prompt: string | null; skippedLinks?: number }
export type ScreenMode = 'basic' | 'advanced'
/** 화면 테마(색 묶음). gray·black·hcDark는 다크. hcLight·hcDark는 고대비 */
export * from './theme'
/** Models the account can pick. 'default' is always first. note: plain Korean when the list could not be read. */
/** CLI 모델 정보. overflow는 Claude의 접기 표시, hidden은 Codex의 선택 목록 제외 표시. */
export interface ModelInfo { value: string; displayName: string; description?: string; efforts: string[]; overflow?: boolean; hidden?: boolean; resolvedModel?: string }
/** info: per-model details from the CLI, in CLI order (absent when only values are known). */
export interface ModelList { models: string[]; info?: ModelInfo[]; note?: string }
export type LoginStatus = 'ok' | 'logged_out' | 'unknown'
export interface ProviderStatus { provider: Provider; account: Account; installed: boolean; version?: string; login: LoginStatus; checking?: boolean; models?: ModelList; efforts?: string[] }
export type CliUpdateResult = { status: 'done' | 'latest'; version: string } | { status: 'disabled' } | { status: 'error'; message: string }

export interface Project {
  missing?: boolean
  id: string
  name: string
  path: string
  createdAt: number
  lastOpenedAt: number
}

/** 대화 = 공식 리드 세션 하나(id = 세션 id, 아직 번호가 없는 새 대화는 임시 번호). 목록은 공식 세션 목록에서 그때그때 만든다 */
export interface Conversation {
  id: string
  provider?: Provider
  archived?: boolean
  projectId: string
  title: string
  leadAccountId: string | null
  /** 'default' = the account's default model */
  leadModel: string
  createdAt: number
  updatedAt: number
}

export interface TreeEntry {
  name: string
  /** 프로젝트 루트 기준 경로, 구분자는 '/' ('' = 루트) */
  relPath: string
  isDir: boolean
}

export interface FileContent {
  text: string
  encoding: 'utf8'
}

export const EDITOR_CHUNK_BYTES = 1024 * 1024
export interface CopyHeader {
  projectId: string
  copyId: string
  modelId: string
  relPath: string
  outside: boolean
  role: string
  baseVersion: string
  eol: string
  bom: boolean
}
export type PrepareMode = 'ask' | 'backup' | 'resume' | 'session'

/** conflict: 편집기가 읽은 뒤 디스크에서 바뀌었거나 지워져 쓰지 않음 */
export type EditorWriteResult = { version: string; conflict?: undefined } | { version?: undefined; conflict: 'changed' | 'deleted' }

export interface EditorFileChunk {
  size: number
  version: string
  /** 아주 큰 파일의 첫 요청은 확인에 필요한 정보만 돌려준다. */
  bytes: Uint8Array | null
}

export type FsChangeKind = 'add' | 'change' | 'unlink' | 'addDir' | 'unlinkDir'

export interface FsChangeEvent {
  projectId: string
  kind: FsChangeKind
  relPath: string
  gitIgnored?: boolean
}

/** 저장소의 .git/HEAD·index·refs 가 바뀜(커밋·스테이징·브랜치 전환). repo = 프로젝트 기준 저장소 경로('.' = 루트) */
export interface GitChangeEvent {
  projectId: string
  repo: string
}

/** invoke 채널: 이름 → (인자) => 결과 */
export interface IpcChannels {
  'help.hanulLicense': () => string
  'help.openSourceLicenses': () => import('./help').PackageLicense[]
  'help.openElectronLicense': (kind: import('./help').ElectronLicense) => void
  'help.info': () => import('./help').HanulInfo
  'help.openLogs': () => void
  'help.openGithub': (page: import('./help').GithubPage) => void
  'help.checkUpdates': () => import('./help').UpdateCheck
  'codexPlugins.cached': (accountId: string, projectId?: string) => CodexPluginsScreen | null
  'codexPlugins.list': (accountId: string, projectId?: string, forceReload?: boolean) => CodexPluginsScreen
  'codexPlugins.action': (accountId: string, projectId: string | undefined, request: CodexPluginAction) => { screen: CodexPluginsScreen; detail?: unknown }
  'plugins.cached': (accountId: string, projectId?: string, available?: boolean) => PluginsScreen | null
  'plugins.list': (accountId: string, projectId?: string, available?: boolean) => PluginsScreen
  'plugins.action': (accountId: string, projectId: string | undefined, request: PluginAction, available?: boolean) => PluginsScreen
  'plugins.mods': (sessionId: string) => ModSnapshot
  'plugins.render': (sessionId: string, request: ModRender) => unknown
  'plugins.modAction': (sessionId: string, request: ModAction) => void
  /** 입력 화면을 그린 뒤 백그라운드 확인을 시작한다. */
  'ai.startChecks': () => void
  /** 기본 계정 먼저. isDefault: 이 PC의 원래 설정 폴더(~/.claude·~/.codex)를 쓰는 계정 */
  'accounts.list': () => (Omit<ProviderStatus, 'provider'> & { account: Account & { workerModel: string; teamExcluded?: boolean }; isDefault: boolean; cliAutoUpdateDisabled: boolean })[]
  'accounts.updateCli': (id: string) => CliUpdateResult
  /** 팀원에서 제외(로그인은 그대로, 일을 맡기지 않음. 리드로는 씀). 앱 전체 설정 */
  'accounts.teamExclude': (id: string, excluded: boolean) => void
  'accounts.add': (provider: Provider, alias?: string) => Account & { workerModel: string }
  'accounts.rename': (id: string, alias: string) => Account & { workerModel: string; workerEffort: string }
  'accounts.login': (id: string) => LoginStatus
  /** 진행 중인 로그인 취소(취소했으면 true) */
  'accounts.loginCancel': (id: string) => boolean
  'accounts.workerModel': (id: string, model: string) => void
  'accounts.permissions': (id: string) => import('../main/accounts/permissions').PermissionSettings
  'accounts.savePermissions': (id: string, mode: string, sandbox: string) => import('../main/accounts/permissions').PermissionSettings
  'accounts.privacy': (id: string) => import('./accountPrivacy').AccountPrivacy
  'accounts.savePrivacy': (id: string, key: import('./accountPrivacy').PrivacyKey, enabled: boolean) => void
  'links.openWeb': (url: string) => void
  'links.openInWorkspace': (projectId: string, kind: 'browser' | 'preview', input: string) => string
  /** recheck: 사용자가 누른 사용량 확인(한도에 막힌 표시를 풀고 다시 본다) */
  'accounts.usage': (id: string, conversationId?: string, recheck?: boolean) => Usage
  'rules.get': () => ReturnType<Rules['snapshot']>
  'rules.getWorker': () => WorkerRules
  'rules.saveWorker': (content: WorkerRulesContent, expected?: WorkerRulesContent) => WorkerRules
  'rules.resetWorker': () => WorkerRules
  'rules.draftWorker': (provider: Provider, history: { role: 'user' | 'lead'; text: string }[], request: string) => Awaited<ReturnType<typeof import('../main/rules/workerDraft').draftWorkerRules>>
  'rules.getUsage': () => UsageRules
  'rules.reviewUsage': (projectId: string | null, provider: Provider, draft: string | null) => UsageReview
  'rules.applyUsage': (reviewId: string) => UsageRules
  'rules.reviewPair': (projectId: string | null) => ReturnType<Rules['reviewPair']>
  'rules.save': (text: string, target: RuleTarget, expected: RuleTexts | null) => boolean
  'rules.change': (action: RuleAction) => void
  'rules.merge': (choice: MergeChoice) => void
  'rules.restore': (id: string) => void
  'rules.project': (projectId: string) => ReturnType<Rules['project']>
  'rules.saveProject': (projectId: string, text: string, target: RuleTarget, expected: RuleTexts | null) => boolean
  'rules.changeProject': (projectId: string, action: RuleAction) => void
  'storage.preview': () => CleanupItem[]
  'storage.clean': (sessionIds: string[]) => boolean
  'projects.list': () => Project[]
  /** 폴더 선택 창을 띄운다. 취소하면 null */
  'projects.add': () => Project | null
  /** 목록에서만 뺀다. 폴더·파일은 지우지 않는다 */
  'projects.relocate': (id: string) => Project | null
  'projects.remove': (id: string) => void
  'projects.touch': (id: string) => Project
  'fs.tree': (projectId: string, relDir: string) => TreeEntry[]
  'fs.mentions': (projectId: string, query: string) => { path: string; name: string; type: 'file' | 'directory' }[]
  'copy.list': (project: string, role: string) => CopyHeader[]
  'copy.begin': (header: CopyHeader) => string
  'copy.append': (id: string, bytes: Uint8Array) => void
  'copy.commit': (id: string) => void
  'copy.remove': (id: string) => void
  'copy.read': (id: string, offset: number) => Uint8Array
  'copy.ready': () => void
  'copy.state': (dirty: boolean, pending: boolean) => void
  'copy.reply': (token: number, ok: boolean) => void
  'fs.resolve': (projectId: string, file: string, checkPreview?: boolean) => ResolvedFile
  'fs.open': (projectId: string) => { absolutePath: string; outside: boolean; relPath: string } | null
  'fs.read': (projectId: string, relPath: string, outside?: boolean) => FileContent
  'fs.readEditor': (projectId: string, relPath: string, outside: boolean, offset: number, version?: string) => EditorFileChunk
  'fs.write': (projectId: string, relPath: string, text: string, outside?: boolean, expected?: string | null) => EditorWriteResult
  'fs.create': (projectId: string, relDir: string, name: string, isDir: boolean) => string
  'fs.rename': (projectId: string, relPath: string, name: string) => string
  'fs.move': (projectId: string, relPath: string, targetDir: string) => string
  'fs.showItem': (projectId: string, relPath: string, outside?: boolean) => void
  'fs.copy': (projectId: string, relPath: string, targetDir: string) => string
  'fs.trash': (projectId: string, relPath: string | string[]) => boolean
  /** 이 프로젝트 폴더의 변경 감시를 시작한다(다른 프로젝트 감시는 멈춤). null이면 멈춤만 */
  'fs.watch': (projectId: string | null) => void
  'conversations.delete': (id: string) => boolean
  'conversations.rename': (id: string, title: string) => void
  'conversations.list': (projectId: string, includeArchived?: boolean) => Conversation[]
  'conversations.setArchived': (id: string, archived: boolean) => Conversation
  /** 고급 모드: 이 프로젝트에서 마지막으로 연 대화(없거나 지워졌으면 null) */
  'conversations.last': (projectId: string) => Conversation | null
  'conversations.setLast': (projectId: string, id: string | null) => void
  /** draftId: 새 대화 화면에서 미리 띄운 대화 AI 번호(조건이 같으면 그 프로세스를 그대로 쓴다) */
  'conversations.create': (projectId: string, title: string, provider: Provider, model: string, draftId?: string, accountId?: string) => Conversation
  'rules.applyShared': (projectId: string | null, text: string, confirmed: boolean, expected: { claude: string | null; codex: string | null; legacy?: string }) => void
  'rules.sendChat': (conversationId: string, text: string) => ChatSnapshot
  'rules.startChat': (projectId: string | null, provider: Provider) => Conversation
  'ai.models': (provider: Provider) => ModelList
  'ai.status': () => ProviderStatus[]
  /** 기본은 본체 기록을 사용한다. Claude 기록을 화면 열기·포커스 때 확인하려면 recheckHistory를 켠다. */
  'chat.leadTransitions': () => [string, LeadTransition][]
  'chat.snapshot': (conversationId: string, recheckHistory?: boolean) => ChatSnapshot
  'chat.send': (conversationId: string, text: string, attachments?: Attachment[], invert?: boolean, choice?: import('./leadUsage').LeadUsageChoice, ideContext?: CodexIdeContext) => import('./leadUsage').ComposerSendResult
  'chat.muteLeadUsage': (conversationId: string) => void
  'chat.backgroundOutput': (conversationId: string, taskId: string, opening: boolean) => BackgroundOutput | undefined
  'chat.permissionMode': (conversationId: string) => ChatPermissionState | undefined
  'worker.view': (conversationId: string, action?: WorkerTabAction) => WorkerViewState
  'worker.history': (conversationId: string, taskId: string) => WorkerHistory
  'chat.subagentTranscript': (subscription: string, request: { conversationId: string; messageId: string; workerTaskId?: string; agentThreadId?: string; live: boolean } | null) => void
  'chat.setPermissionMode': (conversationId: string, mode: string) => ChatPermissionState
  'settings.codexFollowUp': (mode?: import('./codexFollowups').FollowUpMode) => import('./codexFollowups').FollowUpSettings
  'settings.codexRemote': (enabled?: boolean) => import('./remoteControl').CodexRemoteSettings
  'chat.followup': (conversationId: string, text: string, attachments?: Attachment[], invert?: boolean) => void
  'chat.queueFollowup': (conversationId: string, text: string, attachments?: Attachment[]) => FollowupSnapshot
  'chat.cancelFollowup': (conversationId: string, itemId: string, edit: boolean, sessionId?: string | null) => RestoredInput | undefined
  'chat.sendNow': (conversationId: string, itemId: string, sessionId?: string | null) => string | undefined
  'chat.resumeFollowups': (conversationId: string) => FollowupSnapshot
  'attachments.paths': (paths: string[]) => Attachment[]
  'attachments.paste': (dataUrl: string) => Attachment
  'chat.cancel': (conversationId: string) => void
  /** Claude만: 그 사용자 메시지로 코드를 되돌리면 바뀔 파일(공식 rewindFiles dryRun) */
  'chat.rewindPreview': (conversationId: string, userMessageId: string) => RewindPreview
  /** Claude만: 코드(rewindFiles)·대화(forkSession, 그 메시지 바로 앞까지)를 되돌린다 */
  'chat.rewind': (conversationId: string, userMessageId: string, mode: RewindMode) => RewindOutcome
  /** Applies from the next turn (after the running turn if one is running) */
  'chat.setModel': (conversationId: string, model: string) => void
  /** Starts the switch and returns; progress and the result arrive as chat events */
  'chat.switchLead': (conversationId: string, provider: Provider, model: string, accountId?: string, waitForSwitch?: boolean) => string | void
  'settings.alwaysAllowAddons': () => boolean
  'settings.setAlwaysAllowAddons': (enabled: boolean) => void
  'settings.notifications': () => boolean
  'settings.setNotifications': (enabled: boolean) => void
  'settings.follow': (enabled?: boolean) => boolean
  'follow.activeLead': (projectId: string) => string | null
  /** 사용자가 바꾼 단축키. 값을 주면 저장한다 */
  'settings.shortcuts': (keys?: ShortcutKeys) => ShortcutKeys
  /** 표시 언어 설정과 고를 수 있는 언어(기본 제공·추가한 언어 팩) */
  'settings.language': () => import('./i18n/packTypes').LanguageView
  /** 저장만 하고 다시 시작한 뒤 적용된다 */
  'settings.setLanguage': (setting: string) => import('./i18n/packTypes').LanguageView
  /** 선택한 영어 또는 한국어 견본 저장. 취소하면 false */
  'settings.createLanguagePack': (code: import('./i18n/packTypes').BuiltinLanguage) => boolean
  /** 파일을 골라 검사하고 추가. 취소하면 null */
  'settings.addLanguagePack': () => import('./i18n/packTypes').AddPackResult | null
  'settings.removeLanguagePack': (code: string) => import('./i18n/packTypes').LanguageView
  /** 평소 끄기와 같은 정리를 거쳐 다시 시작 */
  'app.restart': () => void
  'settings.theme': () => ThemeName
  'settings.setTheme': (theme: ThemeName) => ThemeName
  /** 테마 고르기 설정(시스템 따르기·라이트/다크용 테마·시스템 고대비 따르기). 값을 주면 저장한다. settings.theme은 이걸 반영한 실제 테마 */
  'settings.themeConfig': (config?: import('./display').ThemeConfig) => import('./display').ThemeConfig
  /** 확대/축소. 값을 주면 바꾸고 모든 창에 적용·저장한다 */
  'settings.zoom': (action?: import('./display').ZoomAction) => number
  /** 간격(조밀·기본·여유)과 움직임 줄이기. 값을 주면 저장하고 모든 창에 바로 적용한다 */
  /** 이 창이 열어야 할 '한울로 열기' 요청을 가져간다(한 번만) */
  'window.takeOpenPaths': () => OpenPathRequest[]
  'settings.display': (display?: import('./display').DisplayPrefs) => import('./display').DisplayPrefs
  /** 화면·코드 글꼴과 글자 크기. 값을 주면 저장하고 모든 창에 바로 적용한다 */
  'settings.fonts': (fonts?: import('./fonts').FontSettings) => import('./fonts').FontSettings
  /** 결과 파일 카드: 이 대화의 답에 적힌 파일만. 없는 파일은 쉬운 말로 거절. saveAs는 취소하면 false */
  'result.open': (conversationId: string, file: string) => void
  'result.saveAs': (conversationId: string, file: string) => boolean
  'result.sentFile': (conversationId: string, messageId: string, file: string, action: 'image' | 'open' | 'show', taskId?: string) => string | undefined
  'result.show': (conversationId: string, file: string) => void
  'permission.current': () => PermissionPopup | null
  'permission.tabs': () => TabPermissionState
  'permission.answer': (id: string, answer: import('../main/adapters/types').PermissionAnswer) => void
  /** 본체 확인 요청(CONFIRM_EVENT)에 대한 한울 팝업 답 */
  'confirm.answer': (id: string, ok: boolean, always?: boolean) => void
  /** Claude 연결 부품(공식 Claude Agent SDK): 설치됨 여부·버전. install은 동의 창을 거쳐 설치한다 */
  'sdk.status': () => { installed: boolean; version: string }
  'sdk.install': () => { installed: boolean; version: string }
}

export type IpcChannel = keyof IpcChannels

export type SettingsChange = 'theme' | 'workspace' | 'fonts' | 'display' | 'zoom' | 'language'
/** room: 메신저 방 하나만 보이는 방 창의 방 번호 */
export interface WindowAssignment { kind: WindowRole | 'room'; room?: string }
/** '한울로 열기'·연결 프로그램 요청: 파일은 편집기 탭, 폴더는 그 프로젝트 */
export type OpenPathRequest = { kind: 'file'; path: string } | { kind: 'folder'; project: Project }
export type SubagentTranscriptEvent = { subscription: string } & ({ messages: Message[] } | { error: string })
/** 진행 알림(AiEvent notice)의 진행 줄 글: 한울의 짧은 이름 + AI가 준 값 그대로 */
export const noticeLine = (e: { label: string; text: string }): string => e.text ? `${e.label}: ${e.text}` : e.label
export type ConfirmPopup = { id: string; title: string; message?: string; details?: string[]; confirmLabel?: string; cancelLabel?: string; alwaysLabel?: string; defaultFocus?: 'cancel' | 'confirm'; danger?: boolean }
export interface OpenConversationEvent { projectId: string; conversationId: string; conversation?: Conversation; project?: Project }

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: string; outsidePath?: string }

type Api0 = {
  onPrepare(cb: (mode: PrepareMode, token: number) => void): () => void
  displayLanguage(): Promise<import('./i18n/packTypes').ActiveLanguage>
  windowAssignment(): Promise<WindowAssignment>
  windowRendered(): Promise<void>
  updateSettings(patch: Partial<import('./update').UpdateSettings>): Promise<void>
  updateState(popupHost?: boolean): Promise<import('./update').UpdateState>
  onUpdateState(cb: (state: import('./update').UpdateState) => void): () => void
  checkForUpdate(): Promise<void>
  restartForUpdate(): Promise<void>
  deferUpdate(): Promise<void>
  openUpdateRelease(): Promise<void>
  closeUpdateWindow(): Promise<void>
  onAddonRun(cb: (event: AddonRunEvent) => void): () => void
  onAddonsChanged(cb: () => void): () => void
  onAddonInput(cb: (input: import('./addons').AddonInput) => void): () => void
  onScheduleChanged(cb: () => void): () => void
  onOpenScheduleNotice(cb: (key: string) => void): () => void
  onMessengerChanged(cb: () => void): () => void
  onStartSchedule(cb: (scheduleId: string, date: string) => void): () => void
  onOpenMessengerRoom(cb: (roomId: string) => void): () => void
  pathForFile(file: File): string
  invoke<C extends IpcChannel>(
    channel: C,
    ...args: Parameters<IpcChannels[C]>
  ): Promise<ReturnType<IpcChannels[C]>>
  onFsChanged(cb: (e: FsChangeEvent) => void): () => void
  onGitChanged(cb: (e: GitChangeEvent) => void): () => void
  /** 이 창 최대화 상태가 바뀜(WINDOW_FRAME_EVENT) */
  onWindowFrame(cb: (maximized: boolean) => void): () => void
  onWindowState(cb: (state: WindowState) => void): () => void
  onSettingsChanged(cb: (change: SettingsChange) => void): () => void
  /** '한울로 열기' 요청이 들어옴(window.takeOpenPaths로 가져간다) */
  onOpenPaths(cb: () => void): () => void
  onRoomWindows(cb: (roomIds: string[]) => void): () => void
  onChatEvent(cb: (event: ChatEvent) => void): () => void
  onSubagentTranscript(cb: (event: SubagentTranscriptEvent) => void): () => void
  onOpenConversation(cb: (e: OpenConversationEvent) => void): () => void
  onChatTabs(cb: (state: import('./chatTabs').ChatTabsState) => void): () => void
  onPermission(cb: (request: PermissionPopup | null) => void): () => void
  onTabPermission(cb: (state: TabPermissionState) => void): () => void
  onConfirmRequest(cb: (request: ConfirmPopup) => void): () => void
  onGitClone(cb: (e: CloneProgress) => void): () => void
}

export interface IpcChannels {
  'addons.theme': (theme: Record<string,string>) => void
  'addons.list': () => import('./addons').AddonList
  'addons.proposals': (conversationId: string) => import('./addons').AddonProposal[]
  'addons.decide': (conversationId: string, id: string, save: boolean, patch?: Partial<import('./addons').AddonManifest>) => { id: string; name: string } | undefined
  'addons.update': (id: string, patch: Partial<import('./addons').AddonManifest>) => void
  'addons.order': (ids: string[]) => void
  'addons.exportMany': (ids: string[]) => boolean
  'addons.rename': (id: string, name: string) => void
  'addons.remove': (id: string) => void
  /** 저장·열기 창에서 취소하면 false */
  'addons.export': (id: string) => boolean
  'addons.import': () => boolean
  /** 필요하면 사용자에게 묻는다. 거절하면 false. prompt·link·file은 화면이 허용을 받은 뒤 직접 연다 */
  'addons.allow': (id: string) => boolean
  /** 가운데 탭 webview의 주소. 거절하면 null */
  'addons.openPage': (id: string) => { url: string; partition: string } | null
  'addons.openWindow': (id: string) => boolean
  /** script 실행. 거절하면 null */
  'addons.run': (id: string, input?: unknown) => import('./addons').AddonRunResult | null
  'addons.stop': (id: string) => void
  'messenger.rooms': (projectId: string) => import('./messenger').MessengerRoom[]
  'messenger.accounts': () => string[]
  'messenger.conversations': (projectId: string, accountId: string, ids: string[]) => Conversation[]
  'messenger.conversation': (projectId: string, id: string) => Conversation | null
  'messenger.unreadBadge': () => { total: number; text: string }
  'messenger.alerts': (roomId: string) => { room: import('./messenger').MessengerRoom; items: import('./messenger').MessengerAlert[] }
  'messenger.room': (roomId: string) => { room: import('./messenger').MessengerRoom; conversation: Conversation | null }
  'messenger.suggestion': (roomId: string, action: import('./messenger').SuggestionAction, provider?: Provider, accountId?: string, progress?: string) => import('./messenger').Suggestion | null
  'schedule.start': (scheduleId: string, date: string, provider?: Provider, accountId?: string, openOnly?: boolean) => {
    room: import('./messenger').MessengerRoom; conversation: Conversation | null; prompt?: string
  }
  'messenger.startSchedule': (roomId: string, alertId: string, provider?: Provider, accountId?: string, openOnly?: boolean) => {
    room: import('./messenger').MessengerRoom; conversation: Conversation | null; prompt?: string
  }
  'messenger.createChat': (projectId: string, conversationId: string) => import('./messenger').MessengerRoom
  'messenger.attach': (roomId: string, conversationId: string) => import('./messenger').MessengerRoom
  'messenger.touch': (roomId: string) => import('./messenger').MessengerRoom
  'messenger.complete': (roomId: string) => import('./messenger').MessengerRoom
  'messenger.reopen': (roomId: string) => import('./messenger').MessengerRoom
  'messenger.continueNew': (roomId: string) => { projectId: string; carry: string }
  'messenger.settings': (patch?: Partial<import('./messenger').MessengerSettings>) => import('./messenger').MessengerSettings
  'schedule.holidays': (year: number) => Record<string, string>
  'schedule.panel': (date: string, month: string, older?: boolean) => import('./schedule').SchedulePanelView
  'schedule.search': (query: string, offset?: number) => import('./schedule').Occurrence[]
  'schedule.change': (id: string, date: string, input: import('./schedule').ScheduleInput) => import('./schedule').Schedule
  'schedule.drop': (id: string, date?: string) => void
  'schedule.detail': (id: string, date: string) => import('./schedule').Occurrence
  'schedule.overlaps': (date: string, time: string, endTime: string, id?: string,
    recurrence?: Pick<import('./schedule').ScheduleInput, 'repeat' | 'weekdays' | 'interval' | 'monthRule' | 'monthDay' | 'weekend' | 'endDate'>) => string[]
  'schedule.setNotifications': (id: string, enabled: boolean) => boolean
  'schedule.openDetail': (id: string, date: string) => void
  'schedule.add': (input: import('./schedule').ScheduleInput) => import('./schedule').Schedule
  'schedule.mark': (id: string, date: string, state: 'complete' | 'later' | 'deleted' | 'cancelled' | 'pending') => void
  'schedule.settings': (patch?: Partial<import('./schedule').ScheduleSettings>) => import('./schedule').ScheduleSettings
}

/** 허용 창에서 열린 편집기 파일을 표시하기 위한 화면 상태. */
export interface EditorFileState { projectId: string; path: string; dirty: boolean }
export interface IpcChannels {
  'editor.files': (files: EditorFileState[]) => void
}
export interface PermissionPopup { openFiles?: { path: string; dirty: boolean }[] }

// ---- 화면 작업 계약 (2026-11-24). 화면 워커는 호출만, 본체 워커가 구현한다 ----
/** 창 역할: mini 미니 창(하나), main 본창(여러 개). 실행할 때 열 창도 이 값 */
export type WindowRole = 'mini' | 'main'
/** 'default' = AI 자체 설정을 따름 */
export type Effort = 'default' | string
/** closeAction: 닫기(✕) 동작 — tray 트레이에 남기기, quit 한울 끄기 */
export type CloseAction = 'tray' | 'quit'
/** mode: 이 창의 화면(미니 창·방 창 basic, 본창 advanced). 창마다 고정 */
export interface WindowState { mode: ScreenMode; pinned: boolean; openOnLaunch: WindowRole; launchAtLogin: boolean; loginShowMini: boolean; closeAction: CloseAction }
export interface CloneProgress { cloneId: string; line: string; done?: boolean; error?: string; project?: Project }
export interface IpcChannels {
  /** 본창을 앞으로(없으면 새로). 부른 창은 그대로 */
  'window.openMain': () => void
  /** 미니 창을 보이고 앞으로(없으면 새로) */
  'window.openMini': () => void
  /** 설정 창(하나)을 열거나 앞으로 */
  'window.openSettings': (target?: Parameters<IpcChannels['team.mode']>[0]) => void
  'window.settingsTeamTarget': () => Parameters<IpcChannels['team.mode']>[0] | undefined
  /** 메신저 방 하나만 따로 작은 창으로 */
  'window.startSchedule': (scheduleId: string, date: string) => void
  'window.openRoom': (roomId: string) => void
  /** 따로 창으로 열린 방 번호들 */
  'window.roomWindows': () => string[]
  /** 이 창이 지금 보이는 메신저 방(없으면 null). 보이면 안 읽음을 지운다 */
  'messenger.viewing': (roomId: string | null) => void
  /** 고정(항상 위). 미니 창에만 적용, 상태는 저장 */
  'window.setPinned': (pinned: boolean) => WindowState
  'window.setLaunchAtLogin': (value: boolean) => WindowState
  'window.setCloseAction': (action: CloseAction) => WindowState
  'window.state': () => WindowState
  /** 새 창(VS Code처럼 같은 한울 안에 창을 하나 더 연다. 프로젝트 없이 시작) */
  'window.new': () => void
  /** 이 창이 지금 보이는 대화(알림을 띄울지 정할 때 씀) */
  'window.viewing': (conversationId: string | null) => void
  'chatTabs.restore': (projectId: string, useLast: boolean) => import('./chatTabs').ChatTabsState | null
  'chatTabs.change': (projectId: string, action: import('./chatTabs').ChatTabAction) => import('./chatTabs').ChatTabsState | null
  /** 머리줄 창 버튼(부른 창에만) */
  'window.control': (action: 'minimize' | 'toggleMaximize' | 'close') => void
  'window.maximized': () => boolean
  /** 이 창이 보이는 프로젝트를 알린다(이벤트를 이 창으로 보내기 위해). exclusive(고급 모드): 다른 창이 이미 열었으면 그 창을 앞으로 가져오고 false */
  'window.setProject': (projectId: string | null, exclusive: boolean) => boolean
  'window.setOpenOnLaunch': (role: WindowRole) => WindowState
  'window.setLoginShowMini': (value: boolean) => WindowState
  'chat.refreshSettings': (conversationId: string) => ProgramSettings
  /** 명시 포커스: 공식 목록으로 외부 변경을 확인한다(Codex만, 바뀌면 refresh 알림) */
  'chat.revalidate': (conversationId: string) => void
  'draft.settings': (draftId: string, key?: 'model' | 'effort', value?: string) => DraftSettings
  'chat.effort': (conversationId: string) => Effort
  /** 다음 턴부터 그 대화에만 적용 */
  'chat.setEffort': (conversationId: string, effort: Effort) => void
  'accounts.workerEffort': (id: string, effort: Effort) => void
  /** PC에 git이 있는지 */
  'git.available': () => boolean
  'git.status': (projectId: string) => GitStatusResult
  'git.repositories': (projectId: string, refresh?: boolean) => string[]
  'git.repoStatus': (projectId: string, repo: string) => GitStatusResult
  'git.operate': (projectId: string, repo: string, operation: GitOperation) => boolean
  'git.diff': (projectId: string, request: GitDiffRequest) => GitDiffResult
  'git.diffFile': (projectId: string, file: string) => GitDiffRequest | null
  'git.diffSummary': (projectId: string, files: string[]) => GitFileSummary[]
  /** Git 목록 줄 수(경로→[추가, 삭제]): 스테이징됨 HEAD↔인덱스, 변경 사항 인덱스↔작업 파일 */
  'git.lineCounts': (projectId: string, repo: string, untracked: string[]) => { staged: Record<string, [number, number]>; changes: Record<string, [number, number]> }
  /** 받을 폴더 선택 창. 취소하면 null */
  'git.pickParent': () => string | null
  /** 복제를 시작하고 cloneId를 바로 돌려준다. 진행은 GIT_CLONE_EVENT, 끝나면 project가 담겨 목록에 추가됨 */
  'git.clone': (url: string, parentDir: string) => string
  'git.cancelClone': (cloneId: string) => void
  /** 프로젝트 안 파일을 Windows 기본 프로그램으로 연다(작은 편집 창의 "기본 프로그램으로 열기") */
  'fs.openExternal': (projectId: string, relPath: string, outside?: boolean) => void
  /** 공식 딥 링크로 데스크톱 앱을 프로젝트 폴더에서 연다. 앱이 없으면 notice */
  'app.openDesktop': (projectId: string, provider: Provider) => { opened: boolean; notice?: string }
}

// ---- 프로젝트 다루기 (2026-11-24): 고급=VS Code처럼 프로젝트 하나, 기본=작업 폴더 하나 ----
/** 기본 모드 작업 폴더와 그 폴더의 (숨은) 프로젝트 */
export interface BasicWorkspace { path: string; projectId: string }
export interface LastLead { provider: Provider; model: string }
export interface IpcChannels {
  /** 고급 모드에서 마지막에 연 프로젝트(최근 목록에서 뺐으면 null) */
  'projects.last': () => Project | null
  /** 여러 프로젝트가 든 상위 폴더인지(안내 한 줄용) */
  'projects.inspect': (id: string) => { multiProject: boolean }
  /** 기본 모드 작업 폴더(없으면 만든다) */
  'basic.workspace': (scope?: 'home') => BasicWorkspace
  /** 폴더 선택 창으로 작업 폴더를 바꾼다. 취소하면 null */
  'basic.changeWorkspace': () => BasicWorkspace | null
  /** 마지막에 쓴 총괄 AI·모델(없으면 null) */
  'basic.lastLead': () => LastLead | null
}

// ---- 계정·명령·크기 (2026-11-24) ----
/** 공식 상태 명령(claude auth status · codex login status)이 알려 준 로그인 정보. 비밀값은 담지 않는다 */
export interface LoginInfo { loggedIn: boolean | null; email?: string; plan?: string; /** 화면에 보일 로그인 방식 */ method?: string; /** 구독 로그인(claude.ai·ChatGPT) */ subscription?: boolean; org?: string; note?: string; checkedAt: number }
/** 'hanul' = 공식 목록에 없는 한울 화면 동작(예: /resume 대화 목록 창) */
export interface ClaudeComposerOptions { agents?: { name: string; description: string; model?: string }[]; outputStyle?: string; outputStyles?: string[] }
export type CommandSource = 'claude-agent' | 'claude-command' | 'codex-skill' | 'codex-command' | 'hanul'
/** 입력창 '/' 명령 목록 한 줄. insert: 고르면 입력창에 넣을 글자(앱 명령은 없음) */
export interface SlashCommand { name: string; source: CommandSource; title?: string; description?: string; argumentHint?: string; insert?: string }
/** 고급 모드 칸 폭(px) */
export interface PaneWidths { sidebar: number; chat: number }
export interface IpcChannels {
  /** refresh=true면 공식 상태 명령을 다시 실행한다 */
  'accounts.loginInfo': (id: string, refresh?: boolean) => LoginInfo
  /** 연결 끊기(공식 logout). 기본 계정은 확인 창. 취소하면 false */
  'accounts.logout': (id: string) => boolean
  /** 추가 계정만: 확인 → 연결 끊기 → 목록에서 뺌. 취소하면 false */
  'accounts.remove': (id: string) => boolean
  /** 그 AI(기본 계정)·프로젝트 폴더의 '/' 명령 목록 */
  'chat.remoteControl': (conversationId: string, action?: 'pair') => void
  'chat.claudeOptions': (id: string, outputStyle?: string) => ClaudeComposerOptions
  'commands.list': (provider: Provider, projectId: string, accountId?: string) => SlashCommand[]
  'settings.paneWidths': () => PaneWidths
  'settings.setPaneWidths': (widths: PaneWidths) => PaneWidths
}

// ---- 대기 화면·AI 팀 (2026-11-24) ----
export type TeamActivity = 'idle' | 'chat' | 'work'
/** 연결된(로그인된) 계정 하나. usage는 기억해 둔 값만(없으면 null) */
/** 단독(맡을 팀원 없음)인지와 그 이유. keep: 이 대화는 사용자가 팀 계속 쓰기를 요청함 */
/** autoExcluded: 자동 단독 전환으로 빠진 계정별 이유(직접 제외와 따로) */
export interface TeamModeInfo {
  phase?: import('./leadUsage').TeamLimitPhase
  teammateId?: string
  limit?: import('./leadUsage').TeamLimitPromptInfo
  solo: boolean; reasons: string[]; keep: boolean; teammateStopPercent: number; stoppedByUsage: boolean; autoExcluded?: Record<string, string> }
export interface TeamMember { accountId: string; provider: Provider; name: string; isDefault: boolean; teamExcluded?: boolean; model?: string; email?: string; plan?: string; usage: Usage | null; activity: TeamActivity; workActivity?: WorkActivity }
export interface IpcChannels {
  /** 새 대화 화면: 대화 AI를 그 프로젝트 폴더에서 미리 띄운다(한 번에 하나). 준비되면 CHAT_EVENT { t: 'ready' } (conversationId = draftId) */
  'draft.prestart': (projectId: string, provider: Provider, model: string, accountId?: string) => { draftId: string; ready: boolean }
  /** 쓰지 않은 미리 띄운 대화 AI를 닫는다(다른 번호면 무시) */
  'draft.stop': (draftId: string) => void
  /** AI 팀: 로그인된 계정과 지금 하는 일 */
  'team.status': (withInfo?: boolean) => TeamMember[]
  /** 단독/오케스트라: 대화가 있으면 그 대화의 리드·팀 계속 쓰기 기준, 없으면(새 대화) 고른 리드 기준 */
  'team.mode': (target: { conversationId?: string; accountId?: string | null; provider?: Provider }) => TeamModeInfo
  'team.chooseLimit': (conversationId: string, choice: import('./leadUsage').TeamLimitChoice) => TeamModeInfo
  'team.setKeep': (conversationId: string, keep: boolean) => TeamModeInfo
}

// ---- 터미널·CLI 화면 (고급 모드만, 2026-11-24) ----
export type TerminalPosition = 'bottom' | 'right' | 'tab'
/** size: 아래쪽이면 높이, 오른쪽이면 폭(px) */
export interface TerminalLayout { position: TerminalPosition; size: number }
/** 터미널 출력(data) 또는 끝남(exit = 종료 코드) */
export interface TerminalEvent { terminalId: string; data?: string; exit?: number; stopped?: true }
export interface ProjectTask { manifest: string; script: string }
export interface ProjectTaskTerminal { terminalId: string; projectId: string; title: string; reused?: true }
/** resume: 한울 대화와 같은 AI 세션을 이어서 연다(그동안 한울 쪽 리드 프로세스는 닫힌다). new: 새 CLI 세션(대화와 연결 안 됨) */
export type CliMode = 'resume' | 'new'
export interface CliRequest { projectId: string; conversationId?: string; provider: Provider; mode: CliMode }
/** bridge: 한울 팀 도구가 붙었는지(대화가 있을 때만) */
export interface CliOpened { terminalId: string; provider: Provider; mode: CliMode; conversationId?: string; bridge: boolean }
export interface IpcChannels {
  /** 프로젝트 폴더에서 기본 셸(PowerShell 7, 없으면 Windows PowerShell)을 연다 */
  'terminal.open': (projectId: string, cols?: number, rows?: number) => { terminalId: string }
  'projectTasks.list': (projectId: string) => { tasks: ProjectTask[]; defaultBuild?: ProjectTask }
  'projectTasks.setBuild': (projectId: string, task: ProjectTask) => void
  'projectTasks.run': (projectId: string, task: ProjectTask, setBuild?: boolean) => ProjectTaskTerminal
  'projectTasks.stop': (terminalId: string) => void
  'terminal.write': (terminalId: string, data: string) => void
  'terminal.resize': (terminalId: string, cols: number, rows: number) => void
  /** 프로세스를 끝낸다(CLI 이어서 열기였으면 한울 대화가 그 세션을 다시 이어 쓴다) */
  'terminal.close': (terminalId: string) => void
  'workspace.state': (projectId: string, recovered?: string[]) => WorkspaceState | null
  'workspace.setState': (projectId: string, state: WorkspaceState) => void
  'terminal.layout': () => TerminalLayout
  'terminal.setLayout': (layout: TerminalLayout) => TerminalLayout
  /** CLI 화면: 리드 AI의 원래 프로그램을 연다 */
  'cli.open': (request: CliRequest, cols?: number, rows?: number) => CliOpened
  /** CLI 답 상태(Claude 공식 훅). unknown이면 끄기 선택을 보인다. */
  'cli.state': (terminalId: string) => 'busy' | 'idle' | 'unknown'
}
export type Api = Api0 & { onCodexPluginsChanged(cb: (event: CodexPluginsChanged) => void): () => void; onClaudeModsChanged(cb: (sessionId: string) => void): () => void; onBrowser(cb: (e: BrowserEvent) => void): () => void; onTerminal(cb: (e: TerminalEvent) => void): () => void }

export interface OfficialSession { id: string; title: string; lastModified: number; createdBy?: string; tag?: string; archived?: boolean; provider?: Provider; accountId?: string }

/** Values read from the original program; never stored with a conversation. */
export interface ProgramSettings { model: string; effort: string }
export interface DraftSettings extends ProgramSettings { ideContextAvailable?: boolean }
export interface ProgramSettingsSession {
  readSettings(): Promise<ProgramSettings>
  writeSettings(key: 'model' | 'effort', value: string): Promise<void>
}

/** Input sent to the original process while its event iterator is running. */
export interface ActiveInputSession {
  enqueue(text: string, options?: { images?: import('../main/attachments').ImageInput[]; userMessageId?: string }): Promise<void>
  resumeFollowups?(): Promise<void>
}

export type PreviewFileTarget = { path: string; format: 'markdown' | 'web' | 'mermaid'; outside: boolean }
export type ResultTarget = { kind: 'browser'; url: string } | ({ kind: 'preview' } & PreviewFileTarget)
export type ResolvedFile = { absolutePath: string; outside: boolean; relPath: string; isDirectory: boolean; missing?: boolean; previewFormat?: PreviewFileTarget['format'] }
/** source: 사용자가 대화 링크를 눌렀는지, AI가 화면을 열었는지 */
export type OpenResultRequest = { type: 'openResult'; source: 'user' | 'ai'; requestId: string; projectId: string; expiresAt: number; target: ResultTarget }
export type Bookmark = { url: string; name: string; icon?: string }
export type BookmarkChange = ({ action: 'add' } & Bookmark)
  | { action: 'remove'; url: string }
  | { action: 'rename'; url: string; name: string }
  | { action: 'move'; url: string; target: string }
export type BrowserEvent = { type: 'bookmarks'; items: Bookmark[] } | { type: 'open'; url: string }
  | { type: 'resultNotice'; message: string } | { type: 'shortcut'; id: ShortcutId } | { type: 'shortcutKeys'; keys: ShortcutKeys } | OpenResultRequest
  /** AI가 브라우저 탭을 쓰는 중. conversationId가 없으면 다 씀 */
  | { type: 'aiUse'; contentsId: number; phase: 'start'; conversationId: string }
  | { type: 'aiUse'; contentsId: number; phase: 'stop' | 'finish' }
  | { type: 'followBrowser'; projectId: string; contentsId: number }
  | { type: 'viewTab'; requestId: string; projectId: string; tabId?: string; use?: boolean }
/** AI가 볼 탭이 있는 곳: webview 번호, 또는 한울 화면에 그린 Preview(Markdown·Mermaid)의 자리와 글 */
export type TabPlace = { contentsId: number } | { pane: { x: number; y: number; width: number; height: number }; text: string }
export interface IpcChannels {
  'browser.followFrame': (contentsId: number) => { image: string; title: string; url: string } | undefined
  'browser.external': (url: string) => void
  /** 브라우저 탭(pageId)의 개발자 도구를 아래 칸 webview(hostId)에 연다. null이면 닫는다 */
  'browser.devTools': (pageId: number, hostId: number | null) => void
  'browser.file': (projectId: string, file: string, outside?: boolean) => { url: string; mime: string }
  'browser.previewFile': (projectId: string, file: string) => string
  'browser.preparePreview': (projectId: string, file: string) => PreviewFileTarget
  /** AI가 볼 탭이 있는 곳(없으면 null) */
  'browser.tabReady': (requestId: string, place: TabPlace | null) => void
  'browser.stopAi': (conversationId: string) => void
  /** AI가 항상 쓸 수 있는 사이트. remove를 주면 지운다 */
  'browser.bookmarks': (change?: BookmarkChange) => Bookmark[]
  'browser.sites': (remove?: string) => string[]
  /** 새 사이트 기본 권한: 값을 주면 저장, 없으면 현재 값 */
  'browser.siteDefault': (value?: 'ask' | 'allow') => 'ask' | 'allow'
  'browser.resultOpened': (requestId: string, tabId: string | null) => void
  'browser.previewHtml': (source: string) => string
  'browser.closePreview': (url: string) => void
  'browser.previewAffected': (url: string, paths: string[]) => boolean
  'browser.previewImage': (projectId: string, file: string) => string
}

export type McpAction = 'reconnect' | 'login' | 'logout' | 'remove' | 'add' | 'toggle' | 'save' | 'uninstall'
export interface McpAdd { name: string; transport: string; target: string; args: string[]; env: string[]; scope?: string; config?: Record<string, unknown> }
export interface McpServer { name: string; status: string; tools: string[]; error?: string; auth?: string; enabled?: boolean; scope?: string; config?: Record<string, unknown>; plugin?: string; fromPlugin?: boolean; editable?: boolean }
export interface McpScreen { servers: McpServer[]; actions: McpAction[]; transports: string[]; scopes: string[]; configFields?: string[] }
export interface IpcChannels {
  'mcp.cached': (accountId: string, projectId?: string) => McpScreen | null
  'mcp.status': (accountId: string, projectId?: string) => McpScreen
  'mcp.action': (accountId: string, projectId: string | undefined, action: McpAction, name: string, value?: boolean | McpAdd) => McpScreen
}
