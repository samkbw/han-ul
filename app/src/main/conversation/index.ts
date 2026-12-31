import { addonTitle } from '../../shared/addonMessage'
import { t } from '../../shared/i18n'
import { accountForHome, findSession, handoffInstructions, officialSessionExists, readChain, sessionLocation, sessionService, type LeadRef, type PreviousLookup } from '../transcript/sessions'
import { MessengerRooms } from '../messenger/rooms'
import { echoMessages } from '../transcript'
import { withCodexAgentStates } from '../adapters/types'
import { splitScheduleReply } from '../../shared/messenger'
import { attachmentBlock, mentionedAttachments, outsideRoot, prepareAttachments, sendableImage, imageDelivery, type ImageInput } from '../attachments'
import type { Attachment, Conversation, LeadTransition, LeadTransitionEvent, WorkActivity, WorkActivityEvent } from '../../shared/ipc-types'
import { applyEchoMessages, applyTranscriptEvent, combineWorkActivity, mergeTranscript, noticeLine, workActivityLabel } from '../../shared/ipc-types'
import { TurnTiming, turnTiming } from '../adapters/timing'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import type { ActiveInputSession, ProgramSettings, ProgramSettingsSession, ChatSnapshot, CodexIdeContext, DraftSettings, Message, ModelInfo, ModelList, ResultFile, ProviderStatus } from '../../shared/ipc-types'
import type { ConversationTitleEvent } from '../../shared/ipc-types'
import { ClaudeAdapter, ClaudeFollowupTurnEnded, claudeTaskActivity, onClaudeInputSettled } from '../adapters/claude'
import { CodexAdapter, CodexFollowupTurnEnded } from '../adapters/codex'
import { aiError, endChildren } from '../adapters/process'
import type { Account, Adapter, AiEvent, ContextUsage, LeadInput, Provider, Session, SubagentState } from '../adapters/types'
import { events } from '../events'
import { errMsg, log, logOp, logOpSync } from '../log'
import { readPermissions, savePermissions, syncSessionPermission } from '../accounts/permissions'
import type { PermissionQueue } from '../permission'
import type { DB } from '../store/db'
import { lastConversation, replaceLastConversation } from '../store/workspace'
import type { SessionInfo } from '../sessions'
import { Aliases, AliasMap, AliasSet } from './alias'
import { leadInstructions, CLI_INSTRUCTIONS, writeInstructions, readHandoffInstructions, readHandoffNote, saveHandoffInstructions, pendingHandoffInstructions, handoffInputStarted } from './instructions'
import { Accounts } from '../accounts'
import { isDefaultHome } from '../accounts/loginInfo'
import { freeAlias } from '../accounts/alias'
import { realAbsolute } from '../projects/paths'
import { Orchestra, type TaskMessage } from '../orchestra'
import { workerInput } from '../orchestra/notifier'
import { followUpMode, followUpModes, type FollowUpMode } from '../../shared/codexFollowups'
import { readSetting, saveSetting } from '../store/settings'
import { HANDOFF_TIMEOUT_MS, handoffMessage, normalizeModels, providerName, withTimeout, type PreviousLead } from './handoff'
import { launchRules } from '../rules'
import { codeRewindNotice, rewindUnsupported } from './rewind'
import type { RewindMode, RewindOutcome, RewindPreview } from '../../shared/ipc-types'
import { usagePrompt, LEAD_USAGE_THRESHOLD, leadLimitWindows, liveUsageWindows, type ComposerSendResult, type LeadUsageChoice, type LeadUsageNotice } from '../../shared/leadUsage'

export function defaultAccount(db: DB, provider: Provider): Account {
  if (provider !== 'claude' && provider !== 'codex') throw new Error(t('ai:chooseAI'))
  const home = path.join(homedir(), `.${provider}`)
  const found = db.prepare('SELECT * FROM accounts WHERE provider = ? AND home = ?').get(provider, home) as Account | undefined
  if (found) return found
  const acc: Account = { id: randomUUID(), provider, name: freeAlias(db, provider === 'claude' ? 'Claude' : 'Codex'), home }
  db.prepare('INSERT INTO accounts (id, provider, name, home) VALUES (?, ?, ?, ?)').run(acc.id, provider, acc.name, home)
  return acc
}

type CliBinding = {
  route: string
  close?: () => Promise<void>
  fallback?: { sessionId: string; instructions: string }
  opening?: Promise<void>
}

type Running = {
  session?: Session; opening?: Promise<void>; active: boolean; switching: boolean; cancelled: boolean; leadTurnEnded?: boolean
  newCodexConversation?: boolean
  needsInitialTitle?: boolean
  leadTransition?: LeadTransition
  /** 진행 중인 리드 전환의 계정. settled: 새 리드로 넘어갔거나 실패해 이전 계정을 더 쓰지 않음 */
  leadSwitch?: { from: string; to: string; settled: Promise<void> }
  rewinding?: boolean
  preparingSend?: boolean
  /** 이번 턴의 사용자 글이 AI에 들어갔는지(멈췄을 때 입력칸으로 되돌릴지 판단) */
  delivered?: boolean
  unsolicitedStream?: AsyncIterable<AiEvent>
  unsolicitedReady?: Promise<void>
  unsolicitedTurn?: Promise<void>
  inputReady?: Promise<void>
  work?: Promise<void>
  lastTurn?: Promise<void>
  pendingSends?: PendingSend[]
  workerImageAttachments?: Map<string, Attachment>
  compactingSession?: Session
  firstUserEchoId?: string
  firstInputConfirmed?: boolean
  /** CLI 화면이 이 대화의 AI 세션을 이어서 쓰는 중(한울 쪽 리드 프로세스는 닫혀 있다) */
  cli?: CliBinding
  remoteBeforeCli?: boolean
  pendingLead?: { provider: Provider; model: string; accountId?: string }
  thinking: string; progress: string; version: number; startedAt?: number
  /** 이번 턴에 AI가 공식으로 준 항목(사용자 메시지 되돌림·답). ID = AI의 ID. 턴이 끝나 공식 기록을 다시 읽으면 기록에 있는 것은 뺀다 */
  items: Message[]
  /** 닫은 세션의 마지막 표시 상태. 이 대화의 공식 기록을 다시 읽어도 같은 줄에 반영한다. */
  closedSubagents?: Map<string, ReadonlyMap<string, SubagentState>>
  /** 이번 턴이 답하는 사용자 메시지의 공식 ID(진행 카드 자리) */
  requestId?: string
  context?: ContextUsage
  suggestion?: string
  permissionChanging?: boolean
  /** 마지막으로 끝난 턴의 상태와 그 턴에 AI가 무엇이든 돌려줬는지(워커 전달 실패 판단) */
  lastStatus?: 'done' | 'error' | 'cancelled'
  responded?: boolean
  /** 이번 턴에 리드가 도구(wait_task·task_status)로 받은 워커 결과: 턴이 끝까지 마치면 전달됨, 아니면 자동 전달로 남긴다 */
  toolClaims?: Set<TaskMessage>
  /** 첫 응답 전에 실패한 워커 전달: 바로 다시 보내지 않고 다음 턴이 끝난 뒤나 새 결과가 올 때 보낸다 */
  deliveryFailed?: boolean
  /** 알림·팀원 결과 처리 턴이 끝나기를 기다리는 사용자 메시지 */
  waitingSends?: { text: string; reason?: 'background-turn' }[]
}
type PendingSend = { text: string; userMessageId?: string; original?: import('../../shared/ipc-types').RestoredInput }
type Notice = AiEvent | WorkActivityEvent | LeadTransitionEvent | ConversationTitleEvent | { t: 'idle' } | { t: 'refresh' } | { t: 'pendingInput' } | { t: 'unsent'; text: string; attachments: Attachment[] } | { t: 'ready'; ok: boolean; message?: string }
function pendingTexts(state: Running): string[] {
  return [...state.pendingSends ?? [], ...state.waitingSends ?? []].map(send => send.text)
}
/** 새 대화 화면에서 미리 띄운 대화 AI(한 번에 하나). 처음 보낼 때 draftId를 대화 번호로 써서 그대로 이어 쓴다 */
type Prestart = { draftId: string; projectId: string; account: Account; model: string; opening: Promise<Session | undefined>; ready: boolean; stopped: boolean; startedAt: number
  /** 새 대화 화면에서 고른 모델·생각 깊이 저장(순서대로). 대화로 넘길 때 이것이 끝난 뒤 첫 턴이 설정을 읽는다 */
  settingsWrite: Promise<void> }
/** 한울 알림: 공식 기록이 아니므로 저장하지 않고, 생길 때 화면의 마지막 메시지 공식 ID(afterId) 뒤에 고정한다 */
type ChatNotice = Message & { source: string; afterId: string | null }
type Lead = { account: Account; cwd: string; model: string; providerSessionId: string | null }
/**
 * 열린 대화(메모리에만): 공식 목록에서 고르거나 새로 만든 리드 세션. DB에 두지 않는다(목록은 공식 세션 목록).
 * needsTag: 한울이 연 새 Claude 리드 세션이라 공식 tagSession('hanul')을 붙여야 목록에 보인다
 */
type Ref = LeadRef & { title: string; titleVersion?: number; createdAt: number; updatedAt: number; needsTag: boolean; handoffTitle?: 'keep' | 'sync'; archived?: boolean; changingArchive?: boolean }
/** 리드를 바꿀 때 새 리드에게 알릴 직전 리드 */
type Previous = { lead: PreviousLead | null; lastSessionId: string | null; lookup?: PreviousLookup }
type History = { messages: Message[]; loadedFor?: { accountId: string; sessionId: string } }
type HistoryRead = { sessionId: string | null; done: Promise<void>; next?: { promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void; force?: string } }

const subagentSessionKey = (accountId: string, sessionId: string) => JSON.stringify([accountId, sessionId])

/** 리드가 입력을 받았음을 뜻하는 소식 */
const receivedTypes = new Set<AiEvent['t']>(['user', 'text', 'reply', 'thinking', 'tool', 'activity'])

export class Conversations {
  attachmentThumbnail: (data: string) => string = () => ''
  private programSettings = new Map<string, ProgramSettings>()
  /** 대화 번호 따라가기(옛 리드 세션 id → 새 id) */
  private aliases = new Aliases()
  private refs = new AliasMap<Ref>(this.aliases)
  private tagging?: Promise<void>
  /** 화면 기록(공식 기록을 읽은 것: 직전 리드들 + 지금 리드) */
  private histories = new AliasMap<History>(this.aliases)
  /** Codex: warm이 방금 설정을 읽은 대화(처음 화면 설정 요청이 다시 읽지 않게) */
  private warmSettings = new Set<string>()
  private historyReads = new Map<Ref, HistoryRead>()
  private notices = new AliasMap<ChatNotice[]>(this.aliases)
  private loggedMissingNoticeAnchors = new WeakSet<ChatNotice>()
  /** 맡긴 일 결과의 바뀐 파일(공식 기록에 없는 한울 정보): 작업 번호로 결과 메시지에 붙인다 */
  private taskFiles = new Map<string, ResultFile[]>()
  private accounts: Accounts
  private deleting = new AliasSet(this.aliases)
  private adapters: Record<Provider, Adapter>
  private running = new Map<Ref, Running>()
  private sessionRoutes = new WeakMap<Ref, string>()
  private stopping = false
  readonly orchestra: Orchestra
  private pending = new AliasMap<{ message: TaskMessage; text: string }[]>(this.aliases)
  /** 리드가 도구로 받고 그 턴이 끝까지 마친 워커 결과(자동 전달하지 않는다) */
  private toolDelivered = new WeakSet<TaskMessage>()
  private drafts = new Map<string, Prestart>()
  private draftById(id?: string): Prestart | undefined {
    return id ? [...this.drafts.values()].find(draft => draft.draftId === id) : undefined
  }
  /** 시험에서 줄일 수 있게 열어 둔다 */
  handoffTimeoutMs = HANDOFF_TIMEOUT_MS
  /** 화면 알림은 지금 번호로 보낸다(옛 번호로 불려도) */
  private notify = (id: string, event: Notice, version: number) => this.notifyRaw(this.aliases.resolve(id), event, version)
  constructor(private db: DB, private userData: string, private permissions: PermissionQueue,
    private notifyRaw: (id: string, event: Notice | Extract<import('../../shared/ipc-types').ChatEvent['event'], { t: 'rekeyed' }>, version: number) => void,
    adapters?: Record<Provider, Adapter>, accounts?: Accounts, openUrl: (url: string) => Promise<void> = async () => { throw new Error(t('ai:browserFailed')) }) {
    this.adapters = adapters ?? { claude: new ClaudeAdapter(), codex: new CodexAdapter() }
    this.accounts = accounts ?? new Accounts(db, userData, this.adapters)
    this.orchestra = new Orchestra(db, userData, this.adapters, this.accounts, permissions,
      message => this.workerMessage(message), (id, text) => {
        this.addNotice(id, null, text, 'orchestra')
        // 앱 시작 직후처럼 아직 열지 않은 대화는 갱신할 화면이 없다. 저장한 알림은 대화를 열 때 읽는다
        if (this.refs.has(id)) this.notify(id, { t: 'refresh' }, ++this.state(id).version)
      }, openUrl)
    // CLI 화면(Claude)이 열려 있는 동안 단독/오케스트라 전환을 공식 UserPromptSubmit http 훅의 추가 문맥으로 알린다(Codex CLI 훅은 비동기라 답을 쓰지 않는다)
    this.orchestra.bridge.hookExtra = async body => {
      if (body?.hook_event_name !== 'UserPromptSubmit' || typeof body.session_id !== 'string') return undefined
      if (typeof body.prompt === 'string' && body.prompt.trimStart().startsWith('/')) return undefined
      const id = this.cliConversation(body.session_id)
      if (!id) return undefined
      const note = await this.orchestra.cliNote(id).catch(e => { log.warn('conversation', `cli note ${id}: ${errMsg(e)}`); return undefined })
      if (!note) return undefined
      log.info('conversation', `cli note ${id} attached to UserPromptSubmit`)
      return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: note } }
    }
    this.orchestra.switchLead = (id, provider, model, accountId) => {
      this.switchTarget(id, provider, accountId)
      const state = this.state(id)
      if (this.deleting.has(id)) { state.pendingLead = undefined; return }
      state.pendingLead = { provider, model: model || 'default', accountId }
      if (!state.active && !state.cli) setImmediate(() => this.finishLeadRequest(id))
      return 'The lead will switch after this turn. Finish your current reply.'
    }
    this.orchestra.requestId = id => this.requestId(id)
    this.orchestra.workerImages = (id, prompt) => {
      // 앱을 다시 켜기 전에 붙인 그림은 공식 기록의 사용자 메시지에서 찾는다
      const images = new Map<string, Attachment>()
      for (const message of this.chatMessages(id)) if (message.role === 'user')
        for (const file of message.attachments ?? []) if (file.kind === 'image') images.set(file.path, file)
      for (const [file, image] of this.runningFor(id)?.workerImageAttachments ?? []) images.set(file, image)
      return mentionedAttachments(prompt, [...images.values()]).filter(image => sendableImage(image.path))
    }
    this.orchestra.resolve = id => this.aliases.resolve(id)
    this.accounts.cancelQuestions = id => this.orchestra.cancelAccountQuestions(id)
    this.orchestra.lookup = id => { const ref = this.refs.get(id); return ref ? { cwd: ref.cwd, leadId: ref.account.id, projectId: ref.projectId, sessionId: ref.sessionId } : undefined }
    this.orchestra.delivered = (id, message) => this.markDelivered(id, message)
    this.orchestra.onDispatch = (id, title, taskId) => {
      this.addNotice(id, null, t('ai:dispatched', { title: title }), 'task-dispatch', false, { kind: 'task_dispatch', taskId, taskTitle: title })
      this.notify(id, { t: 'refresh' }, ++this.state(id).version)
    }
    // 목록의 다른 대화가 바뀌어도 열린 기록을 다시 읽지 않는다.
    sessionService(db).onListChanged?.((account, cwd, changedSessionIds) => {
      for (const [id] of this.runningEntries()) {
        if (this.deleting.has(id) || this.stopping) continue
        const ref = this.refs.get(id)
        if (!ref?.sessionId || ref.cwd !== cwd || (ref.account.id !== account.id && path.resolve(ref.account.home).toLowerCase() !== path.resolve(account.home).toLowerCase())) continue
        if (!changedSessionIds.has(ref.sessionId)) continue
        const route = this.sessionRoute(id)
        void this.refreshHistory(route, undefined, true).then(() => {
          const state = this.runningFor(route)
          if (!state) return
          this.pruneItems(route)
          this.notify(route, { t: 'refresh' }, ++state.version)
        }).catch(e => log.warn('transcript', `list changed ${id}: ${errMsg(e)}`))
      }
    })
  }

  infoMessage(id: string, accountId: string, text: string): void {
    this.addNotice(id, accountId, text, 'info-message')
    const state = this.refs.has(id) ? this.state(id) : undefined
    this.notify(id, { t: 'refresh' }, state ? ++state.version : 0)
  }

  private workerMessage(message: TaskMessage): void {
    const id = message.task.conversation_id
    if (this.deleting.has(id)) return
    // 결과 글은 리드에게 보낸 뒤 AI가 돌려준 공식 메시지로 그린다(한울이 따로 그리지 않는다)
    if (message.files?.length) this.taskFiles.set(message.task.id, message.files)
    if (this.toolDelivered.has(message)) { log.info('conversation', `worker delivery skipped ${this.currentId(id)} task=${message.task.id}: received by tool`); return }
    this.touch(id)
    const pending = this.pending.get(id) ?? []
    // 결과 글 머리에 맡은 AI 종류를 적어, 기록을 다시 그릴 때 리드가 아닌 워커 이름으로 보이게 한다
    const provider = message.accountId ? (this.db.prepare('SELECT provider FROM accounts WHERE id=?').get(message.accountId) as Account | undefined)?.provider : undefined
    pending.push({ message, text: workerInput(message, provider) })
    this.pending.set(id, pending)
    log.info('conversation', `worker delivery queued ${this.currentId(id)} task=${message.task.id}`)
    this.notify(id, { t: 'refresh' }, ++this.state(id).version)
    setImmediate(() => this.drain(id))
  }
  /** 리드가 도구로 받은 결과는 자동 전달 대기열에서 뺀다. */
  private markDelivered(id: string, message: TaskMessage): void {
    const state = this.runningFor(this.currentId(id))
    if (state?.active) {
      // 턴 중에 받은 결과는 그 턴이 끝까지 마칠 때 전달됨으로 확정한다(취소·오류면 자동 전달로 남긴다)
      (state.toolClaims ??= new Set()).add(message)
      log.info('conversation', `worker delivery claimed by tool ${this.currentId(id)} task=${message.task.id}`)
      return
    }
    this.toolDelivered.add(message)
    this.removePending(id, message)
  }
  private removePending(id: string, message: TaskMessage): void {
    const pending = this.pending.get(id)
    if (!pending) return
    const rest = pending.filter(item => item.message !== message)
    if (rest.length !== pending.length) log.info('conversation', `worker delivery received by tool ${this.currentId(id)} task=${message.task.id}`)
    if (rest.length) this.pending.set(id, rest); else this.pending.delete(id)
  }
  private drain(id: string): void {
    const pending = this.pending.get(id)
    if (!pending?.length) return
    if (this.deleting.has(id) || this.stopping || this.runningFor(id)?.work || !this.refs.has(id)) return
    id = this.sessionRoute(id)
    const state = this.state(id)
    if (state.active || state.cli || state.rewinding) return
    if (state.deliveryFailed) {
      state.deliveryFailed = false
      log.info('conversation', `worker delivery held after failure ${id}: retry after the next turn or result`)
      return
    }
    log.info('conversation', `worker delivery starting ${id} tasks=${pending.map(item => item.message.task.id).join(',')}`)
    const text = pending.map(p => p.text).join('\n\n'); this.pending.delete(id)
    state.active = true; state.leadTurnEnded = false; state.cancelled = false; state.thinking = ''; state.progress = ''; state.startedAt = Date.now(); state.requestId = undefined
    this.warnConcurrentProject(id)
    events.emit('turn.started', { conversationId: this.currentId(id) })
    this.publishLeadWork(id, state)
    const info = this.info(id)
    const work = turnTiming.run(new TurnTiming(`${info.account.provider} lead ${id}`), () => this.turn(id, text, info, state, [], undefined, undefined, undefined, true))
      .then(() => {
        if (state.lastStatus === 'done' || state.responded) return
        // 첫 응답 전에 실패하거나 멈춤: 리드가 결과를 받지 못했으므로 대기열 맨 앞에 되돌린다
        this.pending.set(id, [...pending, ...this.pending.get(id) ?? []])
        state.deliveryFailed = true
        log.warn('conversation', `worker delivery failed before response ${id}: ${pending.length} result(s) kept`)
        this.notify(id, { t: 'refresh' }, ++state.version)
      })
    this.track(id, work)
  }

  onStatusChanged: (status: ProviderStatus) => void = () => undefined
  private providerStates = new Map<Provider, ProviderStatus>()
  private checks = new Map<Provider, Promise<void>>()
  status(): ProviderStatus[] {
    return (['claude', 'codex'] as const).map(provider => {
      let state = this.providerStates.get(provider)
      if (!state) {
        state = { provider, account: defaultAccount(this.db, provider), installed: false, login: 'logged_out', checking: true }
        this.providerStates.set(provider, state)
      }
      return state
    })
  }
  refreshStatus(provider?: Provider): Promise<void> {
    this.status()
    return Promise.all((provider ? [provider] : ['claude', 'codex'] as const).map(p => {
      const pending = this.checks.get(p)
      if (pending) return pending
      const state = { ...this.providerStates.get(p)!, checking: true, models: undefined, efforts: undefined }
      this.providerStates.set(p, state)
      this.onStatusChanged(state)
      const step = <T>(name: string, run: () => Promise<T>) => logOp('startup', `${p} ${name}`, run)
      const check = logOp('startup', `${p} check`, async () => {
        const adapter = this.adapters[p]
        if (adapter.check) {
          const { models, efforts, modelInfo, ...result } = await adapter.check(state.account)
          const available = !this.stopping && result.installed && result.login === 'ok'
          return { ...state, ...result, checking: false,
            models: available ? models ? modelList(models, modelInfo) : { models: ['default'], note: t('ai:modelsMissing') } : undefined,
            efforts: available ? efforts ?? ['default'] : undefined }
        }
        const [installed, login] = await Promise.all([
          step('installed', () => adapter.checkInstalled()),
          step('login', () => adapter.loginStatus(state.account)).catch(() => 'unknown' as const)
        ])
        let models: ModelList | undefined
        let efforts: string[] | undefined
        if (!this.stopping && installed.installed && login === 'ok') {
          [models, efforts] = await Promise.all([
            step('models', () => this.readModels(p)),
            step('efforts', () => adapter.listEfforts?.(state.account) ?? Promise.resolve(['default'])).catch(() => ['default'])
          ])
        }
        return { ...state, ...installed, login: installed.installed ? login : 'logged_out' as const, checking: false, models, efforts }
      }).catch(e => {
        log.warn('startup', `${p} status: ${errMsg(e)}`)
        return { ...state, checking: false }
      }).then(result => {
        this.providerStates.set(p, result)
        this.onStatusChanged(result)
      }).finally(() => { this.checks.delete(p) })
      this.checks.set(p, check)
      return check
    })).then(() => undefined)
  }
  /** 이 계정의 로그인이 다른 곳(끝난 답변·계정 목록)에서 확인됨: 시작 확인을 못 한 기본 계정이면 상태와 모델 목록을 다시 읽는다 */
  loginConfirmed(account: Account): void {
    if (this.stopping || !isDefaultHome(account) || this.providerStates.get(account.provider)?.login !== 'unknown') return
    log.info('conversation', `${account.provider} login confirmed after unknown status, refresh`)
    void this.refreshStatus(account.provider)
  }
  /** 대화에 필요한 것은 그 AI 프로세스 자체다. 따로 도는 시작 확인이 아직이면 기다리지 않고 바로 진행한다(로그인 오류는 AI가 직접 알려 준다). */
  async readyForChat(provider: Provider, account?: Account): Promise<void> {
    // 추가 계정의 로그인은 해당 세션이 확인한다. 시작 상태는 기본 계정의 상태다.
    if (account && !isDefaultHome(account)) return
    if (this.providerStates.get(provider)?.checking) return
    await this.waitForProvider(provider)
  }
  /** 시작 확인이 끝난 뒤의 설치·로그인 상태로 쉬운 안내를 만든다. 확인 중 실패한 턴의 오류를 바꿀 때만 쓴다. */
  private async providerProblem(provider: Provider): Promise<string | undefined> {
    await this.checks.get(provider)
    const state = this.providerStates.get(provider)
    if (!state || state.checking) return
    if (!state.installed) return t('ai:installMissing', { provider: providerName(provider) })
    if (state.login === 'logged_out') return t('ai:loginExpired')
  }
  async waitForProvider(provider: Provider): Promise<void> {
    await this.checks.get(provider)
    let state = this.providerStates.get(provider)
    // 시작 때 PC가 느려 확인이 실패했을 수 있다. 보내기 전에 한 번 다시 확인한다.
    if (state && !state.checking && state.login === 'logged_out') {
      log.info('conversation', `${provider} not ok at send, recheck`)
      await this.refreshStatus(provider)
      state = this.providerStates.get(provider)
    }
    if (!state || state.checking) return
    if (!state.installed) throw new Error(t('ai:installMissing', { provider: providerName(provider) }))
    if (state.login === 'logged_out') throw new Error(t('ai:loginExpired'))
  }
  /** 이 계정이 쓸 수 있는 모델만. 못 읽으면 'default'만 쉬운 안내와 함께. */
  async models(provider: Provider): Promise<ModelList> {
    if (this.providerStates.has(provider)) return this.providerStates.get(provider)?.models ?? { models: [] }
    return this.readModels(provider)
  }
  private async readModels(provider: Provider): Promise<ModelList> {
    const account = defaultAccount(this.db, provider)
    try {
      const adapter = this.adapters[provider]
      if (adapter.listModelInfo) {
        const info = await logOp('conversation', `models ${provider}`, () => adapter.listModelInfo!(account))
        return modelList(info.map(m => m.value), info)
      }
      return { models: normalizeModels(await logOp('conversation', `models ${provider}`, () => adapter.listModels(account))) }
    } catch (e) {
      log.warn('conversation', `models ${provider} fallback to default: ${errMsg(e)}`)
      return { models: ['default'], note: t('ai:modelsMissing') }
    }
  }
  async checkModel(provider: Provider, model: string, account?: Account): Promise<void> {
    if (typeof model !== 'string' || !model) throw new Error(t('ai:chooseModel'))
    // 기본 모델은 목록이 필요 없어 시작 확인을 기다리지 않는다.
    if (model === 'default') { await this.readyForChat(provider, account); return }
    const additional = account && !isDefaultHome(account)
    if (!additional) await this.waitForProvider(provider)
    const models = additional ? await this.adapters[provider].listModels(account) : (await this.models(provider)).models
    if (!models.includes(model)) throw new Error(t('ai:modelUnavailable', { model: model }))
  }
  accountForLead(provider: Provider, accountId?: string): Account {
    if (accountId === undefined) return defaultAccount(this.db, provider)
    if (typeof accountId !== 'string' || !accountId) throw new Error(t('ai:chooseAccount'))
    const account = this.accounts.get(accountId)
    if (account.provider !== provider) throw new Error(t('ai:wrongAccount'))
    return account
  }
  create(projectId: string, title: string, provider: Provider, model = 'default', draftId?: string, accountId?: string) {
    const account = this.accountForLead(provider, accountId)
    const draft = this.draftById(draftId)
    const reuse = !!draftId && !!draft && draft.draftId === draftId && !draft.stopped && !this.stopping
      && draft.projectId === projectId && draft.account.id === account.id
    if (draftId && draft?.draftId === draftId && !reuse) void this.stopPrestart(draftId)
    const project = this.db.prepare('SELECT path FROM projects WHERE id=?').get(projectId) as { path: string } | undefined
    if (!project) throw new Error(t('ai:projectMissing'))
    // 아직 AI가 세션 번호를 주지 않은 새 대화: 임시 번호로 열고, 번호를 받으면 그 번호로 바꾼다(rekey)
    const now = Date.now()
    const ref: Ref = { id: reuse ? draftId! : randomUUID(), projectId, cwd: project.path, account, sessionId: null, title: title.trim() || t('ai:newChat'), createdAt: now, updatedAt: now, needsTag: false }
    this.refs.set(ref.id, ref)
    const conversation = this.toConversation(ref)
    const created = this.state(ref.id)
    created.needsInitialTitle = true
    if (provider === 'codex') created.newCodexConversation = true
    if (reuse && draft) {
      // 미리 띄운 프로세스를 이 대화의 대화 AI로 넘긴다(새로 띄우지 않는다)
      for (const [scope, pending] of this.drafts) if (pending === draft) this.drafts.delete(scope)
      const state = this.state(conversation.id)
      state.opening = draft.opening.then(async session => {
        if (!session) return
        // 새 대화 화면에서 고른 모델이 저장된 뒤에 첫 턴이 설정을 읽게 한다(고른 직후 보내도 고른 모델로 시작)
        await draft.settingsWrite
        if (this.stopping || this.deleting.has(conversation.id)) { void session.close(); return }
        this.orchestra.takeLaunchMode(conversation.id)?.()
        state.session = session
        this.watchLeadTurns(conversation.id, session)
        await session.ready
        this.followSession(conversation.id, account, session.sessionId)
      }).catch(e => {
        // 넘겨받은 AI가 준비되지 못했다: 첫 턴이 새로 연다
        log.warn('conversation', `created ${conversation.id} prestarted lead unusable: ${errMsg(e)}`)
        const session = state.session; state.session = undefined
        void session?.close().catch(error => log.warn('conversation', `close prestarted ${conversation.id}: ${errMsg(error)}`))
      }).finally(() => { state.opening = undefined })
      log.info('conversation', `created ${conversation.id} reusing prestarted lead ${provider} (${draft.ready ? 'ready' : 'still starting'}, ${Date.now() - draft.startedAt}ms after prestart)`)
    } else log.info('conversation', `created ${conversation.id} lead ${provider} model ${model}`)
    events.emit('conversation.created', { conversationId: conversation.id })
    return conversation
  }
  /**
   * 새 대화 화면: 고른 대화 AI를 그 폴더에서 바로 띄워 둔다(한 번에 하나).
   * 같은 조건이면 있는 것을 그대로 돌려주고, 다르면 있던 것을 멈추고 새로 띄운다. 준비되면 draftId로 { t: 'ready' }를 알린다.
   */
  prestart(projectId: string, provider: Provider, model = 'default', accountId?: string, scope = 'advanced'): { draftId: string; ready: boolean } {
    if (this.stopping) throw new Error(t('ai:shuttingDown'))
    if (provider !== 'claude' && provider !== 'codex') throw new Error(t('ai:chooseAI'))
    if (typeof model !== 'string' || !model) throw new Error(t('ai:chooseModel'))
    const account = this.accountForLead(provider, accountId)
    const current = this.drafts.get(scope)
    if (current && !current.stopped && current.projectId === projectId && current.account.id === account.id) return { draftId: current.draftId, ready: current.ready }
    if (current) void this.stopPrestart(current.draftId)
    const project = this.db.prepare('SELECT path FROM projects WHERE id=?').get(projectId) as { path: string } | undefined
    if (!project) throw new Error(t('ai:projectMissing'))
    const draftId = randomUUID()
    const draft: Prestart = { draftId, projectId, account, model, ready: false, stopped: false, startedAt: Date.now(), opening: Promise.resolve(undefined), settingsWrite: Promise.resolve() }
    draft.opening = logOp('conversation', `prestart ${draftId} ${provider}:${account.id} (${model})`, async () => {
      const session = await this.openLead({ account, cwd: project.path, model, effort: 'default' }, draftId, undefined, draftId, false, undefined, true)
      if (draft.stopped || this.stopping) { await session.close(); return undefined }
      session.onPermission(async request => this.permissions.deny(request, 'lead prestart', draftId))
      try { await session.ready } catch (e) { await session.close(); throw e }
      if (!draft.stopped) {
        draft.ready = true
        log.info('conversation', `prestart ${draftId} ready ${Date.now() - draft.startedAt}ms`)
        this.notify(draftId, { t: 'ready', ok: true }, 0)
      }
      return session
    }).catch(e => {
      log.warn('conversation', `prestart ${draftId}: ${errMsg(e)}`)
      if (this.drafts.get(scope) === draft) {
        this.drafts.delete(scope)
        this.orchestra.closeLeadServer(draftId)
      }
      if (!draft.stopped) this.notify(draftId, { t: 'ready', ok: false, message: errMsg(e) }, 0)
      return undefined
    })
    this.drafts.set(scope, draft)
    return { draftId, ready: false }
  }
  /** 쓰지 않은 미리 띄운 대화 AI를 닫는다(조건을 바꿨거나 화면을 떠났을 때). draftId가 다르면 아무것도 하지 않는다 */
  async stopPrestart(draftId?: string): Promise<void> {
    const targets = [...this.drafts].filter(([, draft]) => !draftId || draft.draftId === draftId)
    await Promise.all(targets.map(async ([scope, draft]) => {
      this.drafts.delete(scope)
      draft.stopped = true
      try {
        await logOp('conversation', `prestart stop ${draft.draftId}`, async () => { const session = await draft.opening; await session?.close() })
      } finally { this.orchestra.closeLeadServer(draft.draftId) }
    }))
  }
  async stopPrestartScope(scope: string): Promise<void> {
    const draft = this.drafts.get(scope)
    if (draft) await this.stopPrestart(draft.draftId)
  }
  /** 지금 미리 띄워 둔 대화 AI */
  prestartInfo(): { draftId: string; provider: Provider; projectId: string; model: string; ready: boolean } | null {
    const d = this.drafts.get('advanced')
    return d ? { draftId: d.draftId, provider: d.account.provider, projectId: d.projectId, model: d.model, ready: d.ready } : null
  }
  async backgroundOutput(id: string, taskId: string, opening: boolean) {
    if (opening) log.info('conversation', 'background output start')
    const session = this.runningFor(id)?.session
    const output = await session?.backgroundOutput?.(taskId)
    return this.runningFor(id)?.session === session ? output : undefined
  }
  leadWork(id: string): WorkActivity {
    const state = this.runningFor(id)
    const tasks = claudeTaskActivity(state?.session)
    const backgroundTexts = state?.session?.backgroundTexts?.()
    const active = !!state?.active && !state.switching && !state.rewinding && !state.leadTurnEnded
    const preparing = active && !!state?.firstUserEchoId
    return { preparing, lead: active && state?.firstInputConfirmed !== false, background: tasks?.background ?? backgroundTexts?.length, backgroundTexts, backgroundIds: state?.session?.backgroundIds?.(),
      subagents: tasks?.subagents ?? [...state?.session?.subagents?.().values() ?? []].filter(status => status === 'started').length }
  }
  leadAccountWork(accountId: string): WorkActivity {
    return combineWorkActivity([...this.runningEntries()].flatMap(([id]) => this.refs.get(id)?.account.id === accountId ? [this.leadWork(id)] : []))
  }
  leadAccountId(id: string): string | undefined { return this.refs.get(id)?.account.id }
  onLeadWorkChanged: (id: string, activity: WorkActivity) => void = () => undefined
  private publishLeadWork(id: string, state: Running): void {
    const activity = this.leadWork(id)
    this.onLeadWorkChanged(this.currentId(id), activity)
    if (!this.stopping) this.notify(id, { t: 'workActivity', activity }, ++state.version)
  }
  /** 답변 또는 백그라운드 작업이 진행 중인 리드 계정들 */
  chattingAccounts(): string[] {
    const ids: string[] = []
    for (const [id] of this.runningEntries()) {
      if (!workActivityLabel(this.leadWork(id))) continue
      const ref = this.refs.get(id)
      if (ref) ids.push(ref.account.id)
    }
    return ids
  }
  private toConversation(ref: Ref): Conversation {
    return { id: ref.id, provider: ref.account.provider, projectId: ref.projectId, title: addonTitle(ref.title), leadAccountId: ref.account.id, leadModel: 'default', createdAt: ref.createdAt, updatedAt: ref.updatedAt, ...(ref.archived ? { archived: true } : {}) }
  }
  /** 열린 대화의 제목(알림 등). 모르면 undefined */
  title(id: string): string | undefined { return this.refs.get(id)?.title }

  private titleVersion = 0

  private updateTitle(ref: Ref, title: string): void {
    ref.handoffTitle = undefined
    title = addonTitle(title)
    if (ref.title === title) return
    ref.title = title
    ref.titleVersion = ++this.titleVersion
    log.info('conversation', `official title updated ${ref.id}`)
    const state = this.runningFor(ref.id)
    this.notify(ref.id, { t: 'titleChanged', title, accountId: ref.account.id }, state ? ++state.version : 0)
  }
  openConversation(id: string): Conversation | undefined {
    const ref = this.refs.get(id)
    return ref ? this.toConversation(ref) : undefined
  }
  /** 열린 대화의 프로젝트(알림 등) */
  projectOf(id: string): string | undefined { return this.refs.get(id)?.projectId }
  /** 열린 대화의 리드 계정(CLI 화면 등) */
  leadAccount(id: string): Account | undefined { return this.refs.get(id)?.account }
  /** 지금 번호(옛 번호면 새 번호) */
  currentId(id: string): string { return this.aliases.resolve(id) }

  /** 실행 중 콜백은 목록에서 이전 공식 세션을 열어도 실행을 시작한 곳을 따라간다. */
  sessionRoute(id: string): string {
    const ref = this.refs.get(id)
    if (!ref) throw new Error(t('ai:selectChatAgain'))
    let route = this.sessionRoutes.get(ref)
    if (!route) {
      route = randomUUID()
      this.sessionRoutes.set(ref, route)
      this.aliases.link(route, ref.id)
    }
    return route
  }

  /**
   * 대화 목록 = 이 폴더의 공식 세션 목록(계정마다 자기 설정 폴더). Claude는 터미널 /resume 목록 ∪ 한울 리드 표시(tag),
   * Codex는 워커(exec)를 뺀 목록. 아직 공식 목록에 없는 열린 새 대화(번호 전·첫 기록 전)도 둔다.
   * 모든 계정의 목록을 읽지 못하면 오류.
   */
  async list(projectId: string, includeArchived = false): Promise<Conversation[]> {
    return logOp('conversation', `list ${projectId}`, async () => {
      const project = this.db.prepare('SELECT path FROM projects WHERE id=?').get(projectId) as { path: string } | undefined
      if (!project) throw new Error(t('ai:projectMissing'))
      const accounts = this.db.prepare('SELECT id, provider, name, home FROM accounts').all() as Account[]
      await this.processPendingTags()
      const service = sessionService(this.db)
      const titleVersion = this.titleVersion
      const lists = await Promise.all(accounts.map(async account => {
        try { return { account, list: (await service.listSessions(account, project.path, { includeArchived })) ?? await service.listSessions(account, project.path, { fresh: true, includeArchived }) } }
        catch (e) { log.warn('conversation', `list ${account.provider} ${account.id}: ${errMsg(e)}`); return { account, list: null } }
      }))
      if (accounts.length && lists.every(l => !l.list)) throw new Error(t('ai:retryRead'))
      const out = new Map<string, Conversation>()
      for (const { account, list } of lists) for (const session of list ?? []) {
        if (out.has(session.id) || (!includeArchived && session.archived)) continue
        out.set(session.id, this.listedConversation(projectId, project.path, account, session, titleVersion))
      }
      // 아직 공식 목록에 없는 열린 대화(새 대화·첫 기록 전)
      for (const [id, ref] of this.refs) if (ref.projectId === projectId && !out.has(id) && (includeArchived || !ref.archived) && (!ref.sessionId || this.runningFor(id))) out.set(id, this.toConversation(ref))
      return [...out.values()].sort((a, b) => b.updatedAt - a.updatedAt)
    })
  }
  /** 미니 모드는 방에 연결된 공식 세션만 계정별로 조회한다. */
  async messengerConversations(projectId: string, accountId: string, ids: string[]): Promise<Conversation[]> {
    return logOp('conversation', `messenger list ${projectId} ${accountId}`, async () => {
      const project = this.db.prepare('SELECT path FROM projects WHERE id=?').get(projectId) as { path: string } | undefined
      if (!project) throw new Error(t('ai:projectMissing'))
      const account = this.accounts.get(accountId)
      const service = sessionService(this.db)
      const titleVersion = this.titleVersion
      // Claude의 공식 목록은 한 번에 빠르게 읽고, Codex는 방에 필요한 ID만 조회한다.
      // 계정별 호출이므로 다른 AI의 응답을 기다리지 않는다.
      const list = account.provider === 'claude' && ids.length > 1 ? await service.listSessions(account, project.path, { fresh: true, includeArchived: true }) : undefined
      if (list === null) throw new Error(t('ai:listFailed'))
      if (!list && !service.findSession) throw new Error(t('ai:lookupUnsupported'))
      const found = await Promise.all(ids.map(async id => {
        const known = this.refs.getExact(id)
        if (known && known.account.id !== accountId) return null
        if (known && known.projectId === projectId && !known.sessionId) return this.toConversation(known)
        const session = list ? list.find(item => item.id === id) : await service.findSession!(account, project.path, id, true)
        if (!session && known?.projectId === projectId && this.runningFor(id)?.active) return this.toConversation(known)
        return session ? this.listedConversation(projectId, project.path, account, session, titleVersion) : null
      }))
      return found.filter((c): c is Conversation => c !== null)
    })
  }
  async findMessengerConversation(projectId: string, id: string): Promise<Conversation | null> {
    const known = this.refs.getExact(id)
    const accounts = known ? [known.account.id] : (this.db.prepare('SELECT id FROM accounts').all() as { id: string }[]).map(row => row.id)
    const missing = Symbol('missing session')
    try {
      return await Promise.any(accounts.map(async accountId => {
        const [found] = await this.messengerConversations(projectId, accountId, [id])
        if (!found || found.archived) throw missing
        return found
      }))
    } catch (error) {
      if (!(error instanceof AggregateError)) throw error
      const failure = error.errors.find(reason => reason !== missing)
      if (failure !== undefined) throw failure
      return null
    }
  }
  async findTabConversation(projectId: string, id: string, accountId: string, provider: Provider): Promise<Conversation | null> {
    return logOp('conversation', `find tab ${projectId} ${id}`, async () => {
      const project = this.db.prepare('SELECT path FROM projects WHERE id=?').get(projectId) as { path: string } | undefined
      const account = this.db.prepare('SELECT id, provider, name, home FROM accounts WHERE id=? AND provider=?').get(accountId, provider) as Account | undefined
      if (!project || !account) return null
      const known = this.refs.getExact(id)
      if (known && known.account.id !== accountId) return null
      const service = sessionService(this.db)
      const fromList = async () => {
        const list = await service.listSessions(account, project.path, { fresh: true, includeArchived: true })
        if (!list) throw new Error(t('ai:tabSessionFailed'))
        return list.find(session => session.id === id) ?? null
      }
      const session = service.findSession ? await service.findSession(account, project.path, id, true).catch(error => {
        log.warn('conversation', `find tab ${id}: ${errMsg(error)}; falling back to list`)
        return fromList()
      }) : await fromList()
      if (session) return this.listedConversation(projectId, project.path, account, session)
      if (known?.projectId === projectId && (!known.sessionId || this.runningFor(id)?.active)) return this.toConversation(known)
      if (!pendingHandoffInstructions(this.userData, account, id)) return null
      return this.listedConversation(projectId, project.path, account, { id, title: '', lastModified: 0 })
    })
  }
  async findConversation(projectId: string, id: string): Promise<Conversation | null> {
    return logOp('conversation', `find ${projectId} ${id}`, async () => {
      const last = lastConversation(this.db, projectId)
      const pendingHandoff = (): Conversation | null => {
        if (last?.id !== id || !last.accountId || !last.provider) return null
        const account = this.db.prepare('SELECT id, provider, name, home FROM accounts WHERE id=? AND provider=?').get(last.accountId, last.provider) as Account | undefined
        const project = this.db.prepare('SELECT path FROM projects WHERE id=?').get(projectId) as { path: string } | undefined
        if (!account || !project || !pendingHandoffInstructions(this.userData, account, id)) return null
        // 첫 입력 전에는 공식 세션 파일이 없을 수 있다. 마지막 전환 지시문으로 준비 상태만 복원한다.
        return this.listedConversation(projectId, project.path, account, { id, title: '', lastModified: 0 })
      }
      const fallback = () => this.list(projectId).then(list => list.find(c => c.id === id) ?? pendingHandoff())
      const service = sessionService(this.db)
      if (!service.findSession || last?.id !== id || !last.accountId || !last.provider) return fallback()
      const project = this.db.prepare('SELECT path FROM projects WHERE id=?').get(projectId) as { path: string } | undefined
      if (!project) throw new Error(t('ai:projectMissing'))
      const account = this.db.prepare('SELECT id, provider, name, home FROM accounts WHERE id=? AND provider=?').get(last.accountId, last.provider) as Account | undefined
      if (!account) return fallback()
      let session: SessionInfo | null
      try { session = await service.findSession(account, project.path, id) }
      catch (e) { log.warn('conversation', `find ${id}: ${errMsg(e)}; falling back to list`); return fallback() }
      return session ? this.listedConversation(projectId, project.path, account, session) : pendingHandoff()
    })
  }
  private listedConversation(projectId: string, cwd: string, account: Account, session: SessionInfo, titleVersion = this.titleVersion): Conversation {
    const known = this.refs.get(session.id)
    const ref = known?.sessionId === session.id ? known
      : { id: session.id, projectId, cwd, account, sessionId: session.id, title: session.title || t('ai:chat'), createdAt: session.createdAt ?? session.lastModified, updatedAt: session.lastModified, needsTag: false }
    if (!ref.handoffTitle && session.title && (ref.titleVersion ?? 0) <= titleVersion) ref.title = session.title
    ref.archived = session.archived === true
    ref.updatedAt = this.running.has(ref) ? Math.max(ref.updatedAt, session.lastModified) : session.lastModified
    if (known !== ref) {
      this.aliases.redirect(session.id, known?.id ?? session.id)
      this.aliases.unlink(session.id)
      this.refs.set(session.id, ref)
    }
    return this.toConversation(ref)
  }
  private info(id: string): Lead {
    const ref = this.refs.get(id)
    if (!ref) throw new Error(t('ai:selectChatAgain'))
    return { account: ref.account, cwd: ref.cwd, model: this.programSettings.get(ref.account.id)?.model ?? 'default', providerSessionId: ref.sessionId }
  }
  /**
   * AI가 알려 준 리드 세션 번호를 따라간다(/clear 등으로 바뀌면 새 번호만). 번호가 바뀌면 대화 번호도 그 번호로 바꾼다(rekey).
   * 한울이 연 새 Claude 세션은 공식 표시(tag)를 붙일 차례로 둔다(턴이 끝난 뒤 붙인다).
   */
  private followSession(id: string, account: Account, sessionId: string): void {
    if (!sessionId) return
    const ref = this.refs.get(id)
    if (!ref || (ref.sessionId === sessionId && ref.account.id === account.id)) return
    const from = this.aliases.resolve(id)
    const cleared = !!ref.sessionId && ref.account.id === account.id && !this.runningFor(id)?.switching
    log.info('conversation', `lead session ${from} ${ref.account.provider} ${ref.sessionId ?? '-'} -> ${account.provider} ${sessionId}`)
    const before = { ...ref }
    ref.account = account; ref.sessionId = sessionId; ref.needsTag = account.provider === 'claude'; ref.updatedAt = Date.now()
    try { this.rekey(from, sessionId) } catch (error) { Object.assign(ref, before); throw error }
    if (cleared) {
      ref.handoffTitle = undefined
      this.histories.delete(sessionId)
      this.notices.delete(sessionId)
      const state = this.runningFor(sessionId)
      if (state) { state.items = []; state.closedSubagents = undefined }
    }
  }
  /** 대화 번호를 바꾼다: 메모리 상태·작업·워커 세션 줄·마지막 대화 값을 새 번호로 옮기고 화면에 알린다 */
  private rekey(from: string, to: string, handoff?: { ref: Ref; state: Running; route: string }): void {
    if (from === to) return
    const source = this.refs.get(from)!
    const ref = handoff?.ref ?? source
    let applyTeamMode: (() => void) | undefined
    const other = this.refs.getExact(to)
    const existing = other && this.running.get(other)
    if (existing && (existing.session || existing.opening || existing.work || existing.cli))
      throw new Error(t('ai:sessionOpen'))
    this.db.transaction(() => {
      this.db.prepare('UPDATE attachment_roots SET session_id=? WHERE session_id=?').run(to, from)
      this.db.prepare('UPDATE tasks SET project_id=?,lead_account_id=? WHERE conversation_id=?').run(ref.projectId, ref.account.id, to)
      replaceLastConversation(this.db, from, { id: to, accountId: ref.account.id, provider: ref.account.provider })
      this.orchestra.rekey(from, to)
      new MessengerRooms(this.db).rekey(from, to)
      if (handoff) applyTeamMode = this.orchestra.adoptLeadServer(handoff.route, to)
    })()
    if (other) this.running.delete(other)
    if (!handoff) this.histories.move(from, to)
    this.notices.move(from, to)
    this.pending.move(from, to)
    this.deleting.move(from, to)
    if (handoff) {
      this.running.delete(source)
      this.running.set(ref, handoff.state)
      if (source.sessionId) {
        this.aliases.redirect(from, to)
        const oldRoute = this.sessionRoutes.get(source)
        if (oldRoute) this.aliases.link(oldRoute, from)
      } else {
        this.refs.delete(from)
        this.aliases.link(from, to)
      }
    } else {
      this.refs.delete(from)
      this.aliases.link(from, to)
    }
    ref.id = to
    this.refs.set(to, ref)
    applyTeamMode?.()
    log.info('conversation', `rekey ${from} -> ${to}`)
    try { this.notifyRaw(from, { t: 'rekeyed', from, to, accountId: ref.account.id, provider: ref.account.provider, ...(handoff && source.sessionId ? { handoff: true } : {}) }, ++this.state(to).version) }
    catch (error) { log.warn('conversation', `rekey notification ${from} -> ${to}: ${errMsg(error)}`) }
  }
  /** 한울이 연 새 Claude 리드 세션에 공식 표시를 붙인다. 실패하면 다음 턴·앱 시작 때 다시 */
  private async tagIfNeeded(id: string): Promise<void> {
    const ref = this.refs.get(id)
    if (!ref?.needsTag || !ref.sessionId || ref.account.provider !== 'claude') return
    const service = sessionService(this.db)
    if (!service.tagLead) return
    const sessionId = ref.sessionId
    this.db.prepare("INSERT OR IGNORE INTO pending_tags VALUES('claude',?,?,?,?)").run(ref.account.home, sessionId, ref.cwd, Date.now())
    await service.tagLead(ref.account, sessionId, ref.cwd)
    this.db.prepare("DELETE FROM pending_tags WHERE provider='claude' AND home=? AND session_id=?").run(ref.account.home, sessionId)
    if (ref.sessionId === sessionId) ref.needsTag = false
  }
  /**
   * 옮기기(16)가 남긴 예전 한울 Claude 리드 세션에 공식 표시를 붙인다. 붙였거나 세션이 없으면 줄을 지운다.
   * 실패한 줄은 남겨 다음에 앱을 켤 때 다시 한다.
   */
  processPendingTags(): Promise<void> {
    if (!this.tagging) this.tagging = this.migrateTags().finally(() => { this.tagging = undefined })
    return this.tagging
  }
  private async migrateTags(): Promise<void> {
    const rows = this.db.prepare("SELECT provider, home, session_id AS sessionId, cwd FROM pending_tags WHERE provider='claude'").all() as { provider: Provider; home: string; sessionId: string; cwd: string }[]
    if (!rows.length) return
    await logOp('migrate', `tag ${rows.length} earlier lead sessions`, async () => {
      const service = sessionService(this.db)
      let tagged = 0, skipped = 0, failed = 0
      const done = (row: { provider: string; home: string; sessionId: string }) => this.db.prepare('DELETE FROM pending_tags WHERE provider=? AND home=? AND session_id=?').run(row.provider, row.home, row.sessionId)
      for (const row of rows) {
        const account = accountForHome(this.db, row.provider, row.home)
        try {
          if (!service.tagLead) throw Object.assign(new Error(t('ai:unsupportedMethod', { name: 'tagSession' })), { code: 'UNSUPPORTED_METHOD' })
          await service.tagLead(account, row.sessionId, row.cwd); tagged++
          done(row)
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT' || /not found/i.test(errMsg(e))) { skipped++; done(row) }
          else { failed++; log.warn('migrate', `tag ${row.sessionId}: ${errMsg(e)}`) }
        }
      }
      log.info('migrate', `earlier lead sessions: tagged=${tagged} skipped=${skipped} failed=${failed}`)
    })
  }
  private runningFor(id: string): Running | undefined {
    const ref = this.refs.get(id)
    return ref && this.running.get(ref)
  }
  private *runningEntries(): IterableIterator<[string, Running]> {
    for (const [ref, state] of this.running) yield [ref.id, state]
  }
  private state(id: string): Running {
    const ref = this.refs.get(id)
    if (!ref) throw new Error(t('ai:selectChatAgain'))
    let state = this.running.get(ref)
    if (!state) {
      state = { active: false, switching: false, cancelled: false, thinking: '', progress: '', version: 0, items: [] }
      this.running.set(ref, state)
    }
    return state
  }
  warm(id: string): void {
    if (this.stopping || this.refs.get(id)?.archived || this.refs.get(id)?.changingArchive) return
    const requested = id
    id = this.sessionRoute(id)
    const state = this.state(id)
    if (state.active || state.switching || state.session || state.opening || state.cli) return
    const lead = this.info(id)
    state.opening = logOp('conversation', `warm ${id}`, async () => {
      const session = await this.resumeLead(id, lead)
      if (this.stopping) { await session.close(); return }
      session.onPermission(async request => this.permissions.deny(request, 'lead warming', this.currentId(id)))
      state.session = session
      this.watchLeadTurns(id, session)
      await session.ready
      if (session.backgroundTexts?.().length) this.publishLeadWork(id, state)
      this.followSession(id, lead.account, session.sessionId)
      const control = this.settingsSession(session)
      if (control) { try { this.programSettings.set(lead.account.id, await control.readSettings()); this.warmSettings.add(requested) } catch (e) { log.warn('conversation', `warm settings: ${errMsg(e)}`) } }
      if (session.ideContextAvailable) this.notify(this.currentId(id), { t: 'refresh' }, ++state.version)
    }).catch(e => log.warn('conversation', `warm ${id}: ${errMsg(e)}`)).finally(() => { state.opening = undefined })
  }
  /** 다시 켠 뒤 한 번: 리드와 리모트 연결을 기다렸다가 보낸다. 그사이 대화가 시작됐으면 보내지 않는다. */
  async sendAfterRestart(id: string, text: string): Promise<void> {
    await logOp('conversation', `restart message ${id}`, async () => {
      await this.state(id).opening
      const until = Date.now() + 30_000
      while (!this.stopping && Date.now() < until && this.state(id).session?.remoteControl?.state.status !== 'connected') await new Promise(resolve => setTimeout(resolve, 500))
      const state = this.state(id)
      if (this.stopping || state.active || state.switching || state.cli) { log.info('conversation', `restart message ${id}: skipped, conversation in use`); return }
      if (!state.session) throw new Error(t('ai:leadNotStarted'))
      await this.send(id, text)
    })
  }
  startedAt(id: string): number | undefined { return this.runningFor(id)?.startedAt }
  isTurnActive(id: string): boolean { return this.runningFor(id)?.active ?? false }
  /** 목록용으로 이미 메모리에 있는 공식 메시지만 사용한다. */
  latestMessagePreview(id: string): string | undefined {
    const visibleText = (message: Message) => (message.role === 'lead' || message.role === 'user') && !!message.text.trim()
    const live = this.runningFor(id)?.items.findLast(visibleText)
    const saved = this.histories.get(id)?.messages.findLast(visibleText)
    const latest = live && (!saved || live.createdAt >= saved.createdAt) ? live : saved
    return latest?.role === 'user' ? splitScheduleReply(latest.text).text : latest?.text
  }
  activeLead(projectId: string): string | null {
    let latest: { id: string; startedAt: number } | undefined
    for (const [id, state] of this.runningEntries()) {
      if (!state.active || this.projectOf(id) !== projectId) continue
      const startedAt = state.startedAt ?? 0
      if (!latest || startedAt > latest.startedAt) latest = { id, startedAt }
    }
    return latest?.id ?? null
  }
  leadSwitching(id: string): boolean { return this.runningFor(id)?.switching ?? false }
  leadTransitions(): [string, LeadTransition][] {
    return [...this.runningEntries()].flatMap(([id, state]) => state.leadTransition ? [[id, state.leadTransition]] : [])
  }
  private beginLeadTransition(id: string, state: Running, from: Provider, to: Provider, startedAt = Date.now()) {
    state.active = true; state.switching = true; state.cancelled = false
    state.leadTransition = { from, to, startedAt }
    log.info('conversation', `lead transition ${this.currentId(id)} start ${from} -> ${to}`)
    this.notify(id, { t: 'leadTransition', phase: 'started', transition: state.leadTransition }, ++state.version)
  }
  private endLeadTransition(id: string, state: Running, failure?: string) {
    const startedAt = state.leadTransition!.startedAt
    state.active = false; state.switching = false; state.progress = ''
    state.leadTransition = undefined
    const detail = `lead transition ${this.currentId(id)} ${Date.now() - startedAt}ms`
    if (failure) log.warn('conversation', `${detail} failed: ${failure}`)
    else log.info('conversation', `${detail} complete`)
    this.notify(id, { t: 'leadTransition', phase: failure ? 'failed' : 'completed' }, ++state.version)
    this.notify(id, { t: 'idle' }, ++state.version)
  }
  notificationActivity() {
    let leads = 0, queued = 0
    for (const [id, state] of this.runningEntries()) {
      if (state.active || state.work || state.unsolicitedReady || state.switching || state.rewinding) leads++
      queued += (state.pendingSends?.length ?? 0) + (state.waitingSends?.length ?? 0) + (state.session?.followups?.().items.length ?? 0)
    }
    for (const pending of this.pending.values()) queued += pending.length
    return { leads, queued, ...this.orchestra.taskActivity() }
  }
  awaitingFirstUserEcho(id: string): boolean {
    const state = this.runningFor(id)
    return !!(state?.active && state.firstUserEchoId)
  }
  claudePendingInput(id: string): import('../../shared/ipc-types').ClaudePendingInput | undefined {
    if (this.refs.get(id)?.account.provider !== 'claude') return
    const state = this.runningFor(id)
    const queuedInputs = state?.pendingSends?.flatMap(({ userMessageId, original }, index) =>
      userMessageId && userMessageId !== state.firstUserEchoId && original && state.session?.queuedInput?.(userMessageId)
        ? [{ id: userMessageId, index, images: original.attachments.length }] : [])
    return {
      ...(queuedInputs?.length ? { queuedInputs, sendNow: state?.session?.sendNowState?.() } : {}),
      pendingSends: state ? pendingTexts(state) : [],
      pendingSendReason: state?.waitingSends?.[0]?.reason ??
        (state?.compactingSession && state.compactingSession === state.session ? 'compacting' : undefined)
    }
  }
  snapshot(id: string): ChatSnapshot {
    const account = this.refs.get(id)?.account ?? null
    const running = this.runningFor(id)
    const messages = this.chatMessages(id)
    const requestId = running?.active ? running.requestId : messages.findLast(m => m.role === 'user')?.id
    return { remoteControl: running?.session?.remoteControl?.state, remoteControlAvailable: running?.session?.remoteControl?.available, sessionId: this.refs.get(id)?.sessionId, messages, pendingSends: running && pendingTexts(running), ...this.claudePendingInput(id), ...(requestId ? { requestId } : {}), followups: running?.session?.followups?.(), followUp: account?.provider === 'codex' ? { mode: this.followUpSetting(), modes: running?.session?.followupModes?.() ?? [] } : undefined, account, model: (account && this.programSettings.get(account.id)?.model) || 'default', effort: (account && this.programSettings.get(account.id)?.effort) || 'default', switching: !!(running?.switching || running?.rewinding), active: running?.active ?? false,
      leadSwitching: running?.switching ?? false, awaitingFirstUserEcho: this.awaitingFirstUserEcho(id), startedAt: running?.startedAt, context: running?.context, ideContextAvailable: running?.session?.ideContextAvailable, suggestion: running?.suggestion, thinking: running?.thinking ?? '', progress: running?.progress ?? '', version: running?.version ?? 0, workActivity: this.leadWork(id) }
  }
  followUpSetting(): FollowUpMode {
    const saved = readSetting(this.db, 'codexFollowUpMode')
    return followUpModes.includes(saved as FollowUpMode) ? saved as FollowUpMode : 'steer'
  }
  async followUpSettings(mode?: FollowUpMode) {
    if (mode !== undefined) {
      if (!followUpModes.includes(mode)) throw new Error(t('ai:followupMode'))
      logOpSync('followup', `setting ${mode}`, () => saveSetting(this.db, 'codexFollowUpMode', mode))
      for (const [id, state] of this.runningEntries()) this.notify(id, { t: 'refresh' }, ++state.version)
    }
    const session = [...this.running.values()].map(state => state.session).find(session => session?.followupModes)
    const modes = session?.followupModes?.() ?? await (this.adapters.codex as import('../adapters/codex').CodexAdapter).followupModes(defaultAccount(this.db, 'codex'))
    return { mode: this.followUpSetting(), modes }
  }
  private leadUsageMuted = new Map<string, number>()

  private leadUsageNotice(id: string): LeadUsageNotice | undefined {
    if (usagePrompt(this.orchestra.phase(id)) !== 'lead') return
    const { account } = this.info(id)
    const now = Date.now()
    const muted = (this.leadUsageMuted.get(account.id) ?? 0) > now
    if (muted) return
    const usage = this.accounts.knownUsage(account.id)
    const live = liveUsageWindows(usage, now)
    void this.accounts.usage(account.id).catch(e => log.warn('conversation', `lead usage refresh: ${errMsg(e)}`))
    const windows = leadLimitWindows(live)
    const reached = windows.filter(w => w.percent >= LEAD_USAGE_THRESHOLD)
    if (!reached.length) return
    const resets = reached.flatMap(w => w.resetsAt ? [w.resetsAt * 1000] : [])
    const muteUntil = resets.length ? Math.min(...resets) : now + 60 * 60 * 1000
    const state = this.runningFor(id)
    const busy = !!(state?.active || state?.switching || state?.cli || state?.pendingLead || state?.unsolicitedReady ||
      state?.session?.followups?.().items.length || this.orchestra.hasRunningTasks(id))
    const candidate = busy ? undefined : this.accounts.cachedUsage()
      .filter(item => item.account.id !== account.id)
      .map(item => ({ ...item, live: liveUsageWindows(item.usage, now) }))
      .filter(item => !item.usage.blocked && item.live.length > 0 && item.live.length === item.usage.windows.length &&
        item.live.every(w => w.percent < LEAD_USAGE_THRESHOLD))
      .sort((a, b) => Math.max(...a.live.map(w => w.percent)) - Math.max(...b.live.map(w => w.percent)))[0]?.account
    const target = candidate && { id: candidate.id, name: candidate.name, provider: candidate.provider }
    log.info('conversation', `lead usage notice ${id} account=${account.id} provider=${account.provider} windows=${JSON.stringify(windows)} checkedAt=${usage?.checkedAt ?? 'none'} ageMs=${usage ? now - usage.checkedAt : 'none'} muted=${muted} busy=${busy} target=${target?.id ?? 'none'}`)
    return { accountId: account.id, windows, muteUntil, target, busy }
  }

  muteLeadUsage(id: string): void {
    const notice = this.leadUsageNotice(this.currentId(id))
    if (notice) this.leadUsageMuted.set(notice.accountId, notice.muteUntil)
  }

  async sendFromComposer(id: string, text: string, attachments: Attachment[] = [], invert = false, choice?: LeadUsageChoice, ideContext?: CodexIdeContext): Promise<ComposerSendResult> {
    id = this.currentId(id)
    const notice = this.leadUsageNotice(id)
    const current = this.info(id).account
    const activeCodex = current.provider === 'codex' && this.runningFor(id)?.active
    if (!choice && notice?.target) return { id, sent: false, notice }
    if (choice && choice.notice.accountId !== current.id) throw new Error(t('ai:leadChanged'))
    if (choice?.action === 'switch') {
      if (!notice?.target || notice.target.id !== choice.notice.target?.id)
        throw new Error(t('ai:stateChanged'))
      id = (await this.switchLead(id, notice.target.provider, 'default', notice.target.id, true))!
      if (this.info(id).account.id !== notice.target.id) throw new Error(t('ai:leadChangedAgain'))
      this.busy(id)
    } else {
      if (choice?.action === 'mute' && notice) this.leadUsageMuted.set(notice.accountId, notice.muteUntil)
      if (!activeCodex) await this.readyForChat(current.provider, current)
      if (choice && this.info(id).account.id !== current.id) throw new Error(t('ai:leadChanged'))
    }
    const { account } = this.info(id)
    const context = account.provider === 'codex' ? ideContext : undefined
    if (activeCodex || invert) await this.followup(id, text, attachments, invert, context)
    else await this.send(id, text, attachments, undefined, context)
    return { id, sent: true, notice: choice ? undefined : notice, account: { id: account.id, name: account.name, provider: account.provider } }
  }

  async followup(id: string, text: string, attachments: Attachment[] = [], invert = false, ideContext?: CodexIdeContext) {
    if (!text.trim() && !attachments.length) throw new Error(t('ai:enterMessage'))
    const state = this.state(id)
    if (this.info(id).account.provider !== 'codex' || (!state.active && !state.work)) return this.send(id, text, attachments, undefined, ideContext)
    return this.sendActive(id, text, attachments, state, invert, undefined, ideContext)
  }
  async queueFollowup(id: string, text: string, attachments: Attachment[] = []) {
    const state = this.state(id)
    if (!state.active) throw new Error(t('ai:replyFinished'))
    await this.sendActive(id, text, attachments, state, false, 'queue')
    return this.runningFor(id)?.session?.followups?.() ?? { items: [], paused: false }
  }
  async cancelFollowup(id: string, itemId: string, edit: boolean, sessionId?: string | null) {
    const state = this.runningFor(id)
    const session = state?.session
    if (!session || this.refs.get(id)?.sessionId !== sessionId) return
    const original = state.pendingSends?.find(send => send.userMessageId === itemId)?.original
    let restored: import('../../shared/ipc-types').RestoredInput | undefined
    if (session.cancelInput) {
      if (itemId === state.firstUserEchoId) return
      const outcome = await session.cancelInput(itemId)
      if (outcome === 'started') throw new Error(t('ai:alreadySent'))
      if (edit && outcome === 'cancelled') restored = original
      this.finishLeadRequest(id)
    } else {
      restored = await session.deleteFollowup?.(itemId, edit)
    }
    // 이미 대기에서 뺐으므로 그 사이 리드가 바뀌었어도 돌려준다
    return restored
  }
  async sendNow(id: string, itemId: string, sessionId?: string | null) {
    const session = this.runningFor(id)?.session
    if (!session?.sendNow || this.refs.get(id)?.sessionId !== sessionId) return
    if (session.sendNowState && this.claudePendingInput(id)?.queuedInputs?.at(-1)?.id !== itemId) return
    const message = await session.sendNow(itemId, this.info(id).account.provider === 'codex' ? this.leadNote(id) : undefined)
    if (this.runningFor(id)?.session === session && this.refs.get(id)?.sessionId === sessionId) return message
  }
  async resumeFollowups(id: string) {
    const session = this.runningFor(id)?.session as (Session & ActiveInputSession) | undefined
    await session?.resumeFollowups?.()
    return session?.followups?.() ?? { items: [], paused: false }
  }
  /**
   * 화면 메시지 = 공식 기록 + 이번 턴의 공식 항목(기록에 아직 없는 ID만) + 한울 알림(생길 때의 공식 ID 뒤).
   * 같은 것인지는 AI의 ID로만 판단한다(글·시각 비교 없음).
   */
  private chatMessages(id: string): Message[] {
    const history = this.histories.get(id)?.messages ?? []
    const state = this.runningFor(id)
    const ref = this.refs.get(id)
    const pendingIds = ref?.account.provider === 'claude' && state?.pendingSends?.length
      ? new Set(state.pendingSends.map(send => send.userMessageId)) : undefined
    // Claude can write the official history before sending the replay event.
    const visible = pendingIds ? history.filter(message => message.role !== 'user' ||
      !(pendingIds.has(message.id) || message.sourceIds?.some(source => pendingIds.has(source)))) : history
    // 서브에이전트 줄은 AI 프로세스가 아는 상태를 기록보다 앞세운다(기록을 다시 읽어도 그대로)
    const sessionId = state?.session?.sessionId
    const activeKey = ref && sessionId ? subagentSessionKey(ref.account.id, sessionId) : undefined
    const subagents = state?.session?.subagents?.()
    const messages = mergeTranscript(visible, state?.items ?? [])
      .map(message => {
        if (!message.activity || !message.accountId) return message
        const activitySession = message.sessionId ?? ref?.sessionId
        if (!activitySession) return message
        const key = subagentSessionKey(message.accountId, activitySession)
        const closed = state?.closedSubagents?.get(key)
        const live = key === activeKey ? subagents : undefined
        const { taskId, agentThreadIds } = message.activity
        const lookup = (id: string) => live?.get(id) ?? closed?.get(id)
        const states = agentThreadIds?.map(lookup)
        const subagent = lookup(message.id) ?? (taskId ? lookup(taskId) : undefined) ??
          (['started', 'failed', 'interrupted', 'completed'] as const).find(status => states?.includes(status))
        if (!subagent) return message
        const activity = message.provider === 'codex' ? withCodexAgentStates(message.activity, lookup) : message.activity
        return { ...message, activity: { ...activity, status: subagent !== 'started' ? subagent : message.provider === 'claude' ? 'running' : 'inProgress' } }
      })
      .map(message => message.role === 'worker' && message.taskId && this.taskFiles.has(message.taskId) ? { ...message, files: this.taskFiles.get(message.taskId) } : message)
    for (const notice of this.notices.get(id) ?? []) {
      const { afterId, ...message } = notice
      // 붙인 항목이 공식 기록의 합쳐진 메시지로 바뀌었으면 그 메시지가 담은 ID로 찾는다
      const index = afterId === null ? -1 : messages.findIndex(m => m.id === afterId || m.sourceIds?.includes(afterId))
      if (afterId !== null && index < 0 && !this.loggedMissingNoticeAnchors.has(notice)) {
        this.loggedMissingNoticeAnchors.add(notice)
        log.info('conversation', `notice hidden: missing afterId conversation=${this.currentId(id)} notice=${notice.id} afterId=${afterId} count=${messages.length}`)
      }
      // 붙인 항목이 공식 기록에서 빠졌으면(압축 등) 알림도 그 항목과 함께 보이지 않는다
      if (afterId !== null && index < 0) continue
      messages.splice(afterId === null ? 0 : index + 1, 0, message)
    }
    return messages
  }
  sentFileMessage(id: string, messageId: string): Message | undefined { return this.chatMessages(id).find(message => message.id === messageId) }
  /** 이 대화 화면에 보이는 결과 파일(공식 기록의 리드 변경 + 맡긴 일 결과에 붙인 변경) */
  resultFiles(id: string): ResultFile[] { return this.chatMessages(id).flatMap(message => message.files ?? []) }
  /** 같은 요청 겹치기 막기: 답변 중이거나 총괄을 바꾸는 중이면 거절 */
  private ensureWritable(id: string): void {
    const ref = this.refs.get(id)
    if (ref?.changingArchive) throw new Error(t('ai:changingCompletion'))
    if (ref?.archived) throw new Error(t('ai:reopenChat'))
  }
  private busy(id: string): void {
    this.ensureWritable(id)
    if (this.stopping) throw new Error(t('ai:shuttingDown'))
    const state = this.runningFor(id)
    if (state?.rewinding) {
      const message = t('ai:rewinding')
      log.warn('conversation', `${id}: ${message}`)
      throw new Error(message)
    }
    if (state?.permissionChanging) throw new Error(t('ai:changingPermissions'))
    if (state?.switching) throw new Error(t('ai:changingLead'))
    if (state?.active) throw new Error(t('ai:replying'))
    if (state?.cli) throw new Error(t('ai:cliActive'))
  }
  send(id: string, text: string, items: Attachment[] = [], onStart?: (error?: Error) => void, ideContext?: CodexIdeContext): void | Promise<void> {
    if (this.stopping) throw new Error(t('ai:shuttingDown'))
    if (this.deleting.has(id)) throw new Error(t('ai:closingChat'))
    this.ensureWritable(id)
    if (typeof text !== 'string' || (!text.trim() && !items.length)) throw new Error(t('ai:enterMessage'))
    const running = this.state(id)
    if (running.rewinding) this.busy(id)
    const claude = this.info(id).account.provider === 'claude'
    // 알림 턴이 붙는 중이거나 정리 중이면 턴 경계까지만 기다린다.
    const wait = !claude ? running.unsolicitedReady : running.active && running.cancelled ? undefined
      : running.unsolicitedReady ?? (running.active ? undefined : running.unsolicitedTurn)
    if (wait) {
      const reason = claude ? 'background-turn' : undefined
      const waiting = { text: text || items.map(a => a.name).join(', '), reason } as const
      const waitingSends = running.waitingSends ??= []
      waitingSends.push(waiting)
      const event = { t: claude ? 'pendingInput' : 'refresh' } as const
      log.info('conversation', `send waiting for background turn ${this.currentId(id)}`)
      this.notify(id, event, ++running.version)
      const release = () => waitingSends.splice(waitingSends.indexOf(waiting), 1)
      return wait.then(() => {
        release()
        try { return this.send(id, text, items, onStart, ideContext) }
        finally { this.notify(id, event, ++running.version) }
      }, error => { release(); this.notify(id, event, ++running.version); throw error })
    }
    if (running.active && !running.switching && !running.cli) return this.sendActive(id, text, items, running, false, undefined, ideContext)
    this.busy(id)
    this.sendTurn(id, text, items, onStart, undefined, ideContext)
  }
  private prepareSendAttachments(id: string, items: Attachment[], cwd: string) {
    if (items.some(a => a.dataUrl)) this.db.prepare('INSERT OR IGNORE INTO attachment_roots VALUES(?,?)').run(this.currentId(id), this.currentId(id))
    const prepared = logOpSync('attachments', `prepare ${items.length}`, () => prepareAttachments(items, this.userData, this.attachmentThumbnail, this.aliases.resolve(id)))
    prepared.attachments.forEach((a, index) => { a.outside = !items[index].dataUrl && outsideRoot(a.path, cwd) })
    if (prepared.images.length) {
      const state = this.state(id)
      state.workerImageAttachments ??= new Map()
      for (const image of prepared.attachments) if (image.kind === 'image') state.workerImageAttachments.set(image.path, image)
    }
    return prepared
  }
  private sendTurn(id: string, text: string, items: Attachment[], onStart?: (error?: Error) => void, prepared?: ReturnType<typeof prepareAttachments>, ideContext?: CodexIdeContext): void {
    id = this.sessionRoute(id)
    const info = this.info(id)
    prepared ??= this.prepareSendAttachments(id, items, info.cwd)
    const state = this.state(id)
    state.active = true; state.leadTurnEnded = false; state.cancelled = false; state.thinking = ''; state.progress = ''; state.startedAt = Date.now(); state.requestId = undefined
    const userMessageId = randomUUID()
    state.firstUserEchoId = userMessageId
    state.firstInputConfirmed = false
    const pendingSend = { text: text || items.map(a => a.name).join(', '), userMessageId, original: { text, attachments: items } }
    if (info.account.provider === 'claude' && state.pendingSends) state.pendingSends.push(pendingSend)
    else state.pendingSends = [pendingSend]
    state.version++
    // 보낸 글은 그리지 않는다: AI가 공식 ID로 돌려주면(사용자 메시지 되돌림) 그때 그린다
    try { this.touch(id) }
    catch (e) { prepared.cleanup(); state.active = false; this.settlePendingSends(id, state, [userMessageId]); throw e }
    this.warnConcurrentProject(id)
    events.emit('turn.started', { conversationId: this.currentId(id) })
    log.info('conversation', `input preparing ${id} user ${userMessageId} provider=${info.account.provider}`)
    this.publishLeadWork(id, state)
    if (info.account.provider === 'claude') this.notify(id, { t: 'pendingInput' }, ++state.version)
    const timing = new TurnTiming(`${info.account.provider} lead ${id}`)
    this.track(id, turnTiming.run(timing, () => this.turn(id, attachmentBlock(text, prepared.attachments, info.cwd), info, state, prepared.images, onStart, undefined, userMessageId, false, ideContext).then(() => {
      if (!state.cancelled || state.delivered || state.pendingSends?.some(send => send.userMessageId === userMessageId) || this.stopping || this.deleting.has(id)) return
      // 멈출 때까지 AI에 들어가지 않은 글은 입력칸으로 되돌린다(공식 VS Code 확장과 같게)
      log.info('conversation', `send stopped before delivery ${id}`)
      this.notify(id, { t: 'unsent', text, attachments: items }, ++state.version)
    }).finally(prepared.cleanup)))
  }
  async sendAndWait(id: string, text: string): Promise<ChatSnapshot> {
    id = this.sessionRoute(id)
    const sending = this.send(id, text)
    await sending
    await this.runningFor(id)?.work
    return this.snapshot(id)
  }
  private async sendActive(id: string, text: string, items: Attachment[], state: Running, invert = false, forcedMode?: FollowUpMode, ideContext?: CodexIdeContext): Promise<void> {
    id = this.sessionRoute(id)
    const pending: PendingSend = { text: text || items.map(a => a.name).join(', '), userMessageId: this.info(id).account.provider === 'claude' ? randomUUID() : undefined }
    if (pending.userMessageId) pending.original = { text, attachments: items }
    const pendingSends = state.pendingSends ??= []
    pendingSends.push(pending)
    if (pending.userMessageId) this.notify(id, { t: 'pendingInput' }, ++state.version)
    let cleared = false
    const clearPending = () => {
      if (cleared) return
      cleared = true
      const index = pendingSends.indexOf(pending)
      if (index >= 0) {
        pendingSends.splice(index, 1)
        if (pending.userMessageId && state.pendingSends === pendingSends) this.notify(id, { t: 'pendingInput' }, ++state.version)
      }
    }
    const ready = state.inputReady
    const previous = this.runningFor(id)?.work
    const unsolicitedReady = state.unsolicitedReady
    const lastTurn = state.lastTurn
    const sessionBefore = state.session
    let codex = false
    let prepared: ReturnType<typeof prepareAttachments> | undefined
    const turnChanged = () => new Error(t('ai:replyFinished'))
    const blocked = () => (codex && state.cancelled) || state.cli || state.switching || this.stopping || this.deleting.has(id)
    const sendNext = async () => {
      if (forcedMode || (!text.trim() && !items.length)) throw turnChanged()
      await previous
      if (blocked() || state.active || state.unsolicitedReady || state.lastTurn !== lastTurn || (sessionBefore && state.session !== sessionBefore) || this.runningFor(id) !== state || this.info(id).account.provider !== 'codex') throw turnChanged()
      this.busy(id)
      clearPending()
      log.info('conversation', `sending Codex follow-up as next turn ${id}`)
      this.sendTurn(id, text, items, undefined, prepared, ideContext)
      prepared = undefined
    }
    try {
      codex = this.info(id).account.provider === 'codex'
      const checkTurn = () => {
        if (blocked() || (codex && (state.rewinding || state.permissionChanging))) throw turnChanged()
        if (!state.active && codex && !forcedMode) throw new CodexFollowupTurnEnded()
        if (!codex && (!state.active || state.inputReady !== ready)) throw new ClaudeFollowupTurnEnded()
        if (!state.active || state.inputReady !== ready) throw turnChanged()
      }
      await ready
      checkTurn()
      const session = state.session as (Session & ActiveInputSession) | undefined
      if (!session || !('enqueue' in session)) throw new Error(t('ai:inputUnsupported'))
      const info = this.info(id)
      prepared = this.prepareSendAttachments(id, items, info.cwd)
      const delivery = imageDelivery(attachmentBlock(text, prepared.attachments, info.cwd), prepared.images,
        prepared.images.length ? await this.adapters[info.account.provider].supportsImages?.(info.account, info.model) ?? true : true)
      checkTurn()
      if (info.account.provider === 'codex') {
        let mode = followUpMode(forcedMode ?? this.followUpSetting(), invert, session.followupModes?.() ?? ['steer'])
        const queueAttempted = mode === 'queue'
        let accepted = queueAttempted && !!await session.queueFollowup?.(delivery.text, delivery.images)
        if (mode === 'queue' && !accepted) mode = followUpMode('steer', false, session.followupModes?.() ?? [])
        if (!accepted && mode === 'interrupt' && !forcedMode) {
          checkTurn()
          if (await session.interruptFollowup?.()) {
            await sendNext()
            return
          } else mode = followUpMode('steer', false, session.followupModes?.() ?? [])
        }
        if (!accepted && mode === 'steer') {
          checkTurn()
          const input = this.leadInput(id, delivery.text, { images: delivery.images })
          await session.enqueue(delivery.text, input); accepted = true
        }
        if (!accepted && !queueAttempted && session.followupModes?.().includes('queue')) {
          checkTurn()
          mode = 'queue'; accepted = !!await session.queueFollowup?.(delivery.text, delivery.images)
        }
        if (!accepted) { await sendNext(); return }
        // 공식 대조(2026-12-15): Codex webview.asar 448563.52dbe3f1e8.js:51 — 예약 접수는 대기 목록에만 표시하고 본문은 서버 턴을 따라간다.
        if (mode !== 'steer') clearPending()
      } else {
        const input = this.leadInput(id, delivery.text, { images: delivery.images, userMessageId: pending.userMessageId })
        await session.enqueue(delivery.text, input)
      }
      this.touch(id)
      if (delivery.notice) this.addNotice(id, null, delivery.notice, 'worker-delivery')
      this.notify(id, { t: 'refresh' }, ++state.version)
    } catch (error) {
      clearPending()
      if (codex && !forcedMode && error instanceof CodexFollowupTurnEnded) return await sendNext()
      if (!codex && error instanceof ClaudeFollowupTurnEnded) {
        await (unsolicitedReady ?? previous)
        if (blocked() || this.runningFor(id) !== state || this.info(id).account.provider !== 'claude') throw turnChanged()
        log.info('conversation', `Claude follow-up sending after turn boundary ${id}`)
        return await this.send(id, text, items)
      }
      throw error
    } finally { prepared?.cleanup() }
  }
  private leadNote(id: string): NonNullable<LeadInput['leadNote']> {
    return onDelivery => this.orchestra.leadNote(id, onDelivery)
  }
  private leadInput(id: string, text: string, input: LeadInput): LeadInput {
    if (text.trimStart().startsWith('/')) return input
    return { ...input, leadNote: this.leadNote(id) }
  }
  private warnConcurrentProject(id: string): void {
    const cwd = realAbsolute(this.info(id).cwd).toLowerCase()
    const activeTurn = [...this.runningEntries()].some(([other, state]) => other !== this.currentId(id) && state.active && realAbsolute(this.info(other).cwd).toLowerCase() === cwd)
    const activeTask = this.db.prepare(`SELECT p.path FROM tasks t JOIN projects p ON p.id=t.project_id
      WHERE t.conversation_id<>? AND t.status IN ('running','question')`).all(this.aliases.resolve(id)) as { path: string }[]
    if (!activeTurn && !activeTask.some(p => realAbsolute(p.path).toLowerCase() === cwd)) return
    this.addNotice(id, null, t('ai:projectConflict'), 'project-conflict')
    this.notify(id, { t: 'refresh' }, ++this.state(id).version)
  }
  private track(id: string, work: Promise<void>): void {
    const tracked = this.state(id)
    tracked.lastTurn = work
    tracked.work = work
    void work.finally(() => {
      const state = this.runningFor(id)
      if (state?.work !== work) return
      state.work = undefined
      this.finishLeadRequest(id)
      setImmediate(() => this.drain(id))
    }).catch(e => log.error('conversation', `turn cleanup: ${String(e)}`))
  }
  private settingsSession(session?: Session): (Session & ProgramSettingsSession) | undefined {
    return session && 'readSettings' in session && 'writeSettings' in session ? session as Session & ProgramSettingsSession : undefined
  }
  async refreshAccountSettings(accountId: string): Promise<void> {
    for (const [id] of this.runningEntries()) {
      try {
        if (this.info(id).account.id !== accountId) continue
        await this.refreshSettings(id)
        this.notify(id, { t: 'refresh' }, ++this.state(id).version)
      }
      catch (e) { log.warn('conversation', `settings terminal refresh: ${errMsg(e)}`) }
    }
    for (const draft of this.drafts.values()) if (draft.account.id === accountId) await this.draftSettings(draft.draftId)
  }
  async remoteControl(id: string, action?: 'pair'): Promise<void> {
    if (!this.hasLead(id)) return
    const state = this.state(id)
    this.warm(id)
    await state.opening
    await state.session?.ready
    if (action === 'pair') await state.session?.remoteControl?.pair?.()
    else await state.session?.remoteControl?.toggle()
  }
  async claudeOptions(id: string, outputStyle?: string): Promise<import('../../shared/ipc-types').ClaudeComposerOptions> {
    let session: Session | undefined
    const draft = this.draftById(id)
    if (draft) {
      if (draft.account.provider !== 'claude') return {}
      session = await draft.opening
    } else {
      if (!this.hasLead(id) || this.info(id).account.provider !== 'claude') return {}
      const state = this.state(id)
      if (state.cli || state.switching) return {}
      this.warm(id)
      await state.opening
      session = state.session
    }
    if (!session?.claudeOptions) { log.warn('conversation', 'Claude composer options unavailable'); return {} }
    return session.claudeOptions(outputStyle)
  }
  async refreshSettings(id: string): Promise<ProgramSettings> {
    if (!this.hasLead(id)) return { model: 'default', effort: 'default' }
    const info = this.info(id)
    const state = this.state(id)
    // Codex: 이 요청이 연 warm이 방금 설정을 읽었으면 다시 읽지 않는다
    const warmed = info.account.provider === 'codex' && !state.session && !state.opening && !state.active && !state.switching && !state.cli
    this.warm(id)
    await state.opening
    if (warmed && this.warmSettings.delete(id) && this.programSettings.has(info.account.id)) { log.debug('conversation', `settings ${id}: read by warm`); return this.programSettings.get(info.account.id)! }
    const session = this.settingsSession(state.session)
    if (session) {
      try { this.programSettings.set(info.account.id, await session.readSettings()) }
      catch (e) { log.warn('conversation', `read settings ${id}: ${errMsg(e)}`) }
    }
    return this.programSettings.get(info.account.id) ?? { model: 'default', effort: 'default' }
  }
  async readPermissionMode(id: string) {
    if (!this.hasLead(id)) return
    const state = this.state(id)
    if (state.cli || state.switching) return
    this.warm(id)
    await state.opening
    if (state.cli || state.switching || !this.hasLead(id)) return
    // AI가 직접 바꾼 모드와 Codex 계획 모드는 유지하고, 그 외에는 원래 설정 파일을 따른다
    return state.session ? state.session.permissionModeFromEvent ? state.session.readPermissionMode?.() : syncSessionPermission(this.info(id).account, state.session) : undefined
  }
  /** 대화 권한 선택 = 원래 설정 파일 변경. 공식 명령이 받아들인 값만 파일에 쓰고 같은 계정의 실행 중 리드·워커에 바로 적용한다 */
  async setPermissionMode(id: string, mode: string) {
    this.busy(id)
    const state = this.state(id)
    this.warm(id)
    await state.opening
    this.busy(id)
    const session = state.session
    if (!session?.setPermissionMode) throw new Error(t('ai:permissionUnavailable'))
    state.permissionChanging = true
    try {
      const account = this.info(id).account
      const result = await session.setPermissionMode(mode)
      if (account.provider === 'codex' && mode === 'plan') return result
      const saved = readPermissions(account)
      if (saved.mode !== result.mode) savePermissions(account, result.mode, saved.sandbox, this.userData)
      for (const [other, running] of this.runningEntries()) {
        if (other === this.currentId(id) || !running.session?.setPermissionMode || !this.hasLead(other) || this.info(other).account.id !== account.id) continue
        await running.session.setPermissionMode(result.mode).catch(e => log.warn('conversation', `permission ${other}: ${errMsg(e)}`))
      }
      await this.orchestra.applyPermissionMode(account.id, result.mode)
      return result
    } finally {
      state.permissionChanging = false
    }
  }
  async draftSettings(id: string, key?: 'model' | 'effort', value?: string): Promise<DraftSettings> {
    const draft = this.draftById(id)
    if (!draft || draft.draftId !== id) return { model: 'default', effort: 'default' }
    const { account } = draft
    const work = draft.settingsWrite.then(async () => {
      const session = this.settingsSession(await draft.opening)
      if (!session) return
      try {
        if (key && value && (await session.readSettings())[key] !== value) await session.writeSettings(key, value)
        this.programSettings.set(account.id, await session.readSettings())
      } catch (e) { log.warn('conversation', `draft settings ${id}: ${errMsg(e)}`) }
    })
    draft.settingsWrite = work
    await work
    const settings = this.programSettings.get(account.id) ?? { model: 'default', effort: 'default' }
    const ideContextAvailable = (await draft.opening)?.ideContextAvailable
    return ideContextAvailable === undefined ? settings : { ...settings, ideContextAvailable }
  }
  private async writeSettings(id: string, key: 'model' | 'effort', value: string): Promise<void> {
    await this.refreshSettings(id)
    const session = this.settingsSession(this.runningFor(id)?.session)
    if (!session) { log.warn('conversation', `settings control unavailable ${id}`); return }
    try { if ((await session.readSettings())[key] === value) return; await session.writeSettings(key, value) }
    catch (e) { log.warn('conversation', `write settings ${id} ${key}: ${errMsg(e)}`) }
    await this.refreshSettings(id)
    const info = this.info(id)
    const current = this.runningFor(id)?.session
    if (current?.sessionId) this.followSession(id, info.account, current.sessionId)
    await this.refreshHistory(id)
    this.notify(id, { t: 'refresh' }, ++this.state(id).version)
  }
  async setModel(id: string, model: string): Promise<void> {
    if (this.stopping) throw new Error(t('ai:shuttingDown'))
    if (this.runningFor(id)?.switching) throw new Error(t('ai:changingLead'))
    const info = this.info(id)
    await this.checkModel(info.account.provider, model, info.account)
    await this.writeSettings(id, 'model', model)
  }
  effort(id: string): string { return this.programSettings.get(this.info(id).account.id)?.effort ?? 'default' }
  async efforts(provider: Provider): Promise<string[]> {
    if (this.providerStates.has(provider)) return this.providerStates.get(provider)?.efforts ?? []
    const account = defaultAccount(this.db, provider)
    return this.adapters[provider].listEfforts?.(account) ?? ['default']
  }
  async setEffort(id: string, effort: string): Promise<void> {
    const info = this.info(id)
    if (!(await this.efforts(info.account.provider)).includes(effort)) throw new Error(t('ai:unsupportedEffort'))
    const model = this.providerStates.get(info.account.provider)?.models?.info?.find(m => m.value === info.model)
    if (model && effort !== 'default' && !model.efforts.includes(effort)) throw new Error(t('ai:modelEffort', { effort: effort }))
    await this.writeSettings(id, 'effort', effort)
  }
  private touch(id: string): void {
    const ref = this.refs.get(id)
    if (ref) ref.updatedAt = Date.now()
  }
  /** 한울 알림을 지금 화면의 마지막 메시지(공식 ID) 뒤에 고정한다 */
  /** asClaude: 공식 확장처럼 Claude 답변 모양으로 넣는다(Remote Control 안내) */
  private addNotice(id: string, accountId: string | null, text: string, source: string, asClaude = false,
    dispatch?: { kind: 'task_dispatch'; taskId: string; taskTitle: string }): void {
    const notices = this.notices.get(id) ?? []
    const afterId = this.chatMessages(id).at(-1)?.id ?? null
    const notice: ChatNotice = { id: randomUUID(), role: asClaude ? 'lead' : 'system', accountId, provider: asClaude ? 'claude' : accountId ? (this.db.prepare('SELECT provider FROM accounts WHERE id=?').get(accountId) as Account | undefined)?.provider ?? null : null,
      text, source, kind: null, ...dispatch, createdAt: Date.now(), afterId }
    const duplicate = notices.some(existing => existing.source === source && existing.accountId === accountId && existing.afterId === afterId)
    notices.push(notice)
    this.notices.set(id, notices)
    this.touch(id)
    log.info('conversation', `notice added ${this.currentId(id)} source=${source} notice=${notice.id} afterId=${afterId ?? 'none'} duplicate=${duplicate}`)
  }
  /**
   * CLI 화면 "지금 대화 이어서 열기": 같은 AI 세션을 두 프로세스가 같이 쓰지 않게 한울 쪽 리드 프로세스를 먼저 닫는다.
   * 닫는 동안·CLI가 열려 있는 동안은 보내기·미리 띄우기·결과 전달 턴을 막는다. leaveCli로 풀린다.
   */
  async enterCli(id: string, close?: () => Promise<void>): Promise<{
    account: Account; cwd: string; route: string; resumeId?: string; instructionsFile: string; handoff: string
    server: import('../adapters/types').McpServerConfig
  }> {
    this.busy(id)
    const lead = this.info(id)
    if (!lead.providerSessionId) throw new Error(t('ai:noSession'))
    const state = this.state(id)
    const route = randomUUID()
    this.aliases.link(route, this.currentId(id))
    const cli: CliBinding = { route, close }
    state.remoteBeforeCli = lead.account.provider === 'codex' ? ['connected', 'connecting'].includes(state.session?.remoteControl?.state.status ?? '') : state.session?.remoteControl?.state.status === 'connected'
    state.cli = cli
    try {
      await logOp('conversation', `cli enter ${id}`, () => this.closeLead(id, state, 'cli enter'))
      const exists = await officialSessionExists(this.db, lead.account, lead.cwd, lead.providerSessionId)
      const resumeId = exists === false ? undefined : lead.providerSessionId
      const handoff = readHandoffInstructions(this.userData, lead.account, lead.providerSessionId)
      if (!resumeId) {
        log.info('conversation', `cli enter ${id}: ${lead.account.provider} session ${lead.providerSessionId} has no official history yet, opening a new CLI session`)
        if (handoff) cli.fallback = { sessionId: lead.providerSessionId, instructions: handoff }
      }
      const global = launchRules(this.db, lead.account)
      const mode = await this.orchestra.launchTeam(id, lead.account.id, false, resumeId ? { provider: lead.account.provider, sessionId: resumeId } : undefined)
      const instructionsFile = writeInstructions(this.userData, this.currentId(id), [leadInstructions(this.userData, mode.solo, mode.keep, mode.phase, mode.teammateId), mode.solo ? '' : CLI_INSTRUCTIONS, global, this.scheduleGuide(id), handoff].filter(Boolean).join('\n\n'))
      return { account: lead.account, cwd: lead.cwd, route, resumeId, instructionsFile, handoff, server: await this.orchestra.leadServer(route, true) }
    } catch (e) { this.leaveCli(route); throw e }
  }
  /** CLI 화면이 열린 Claude 대화 중 이 공식 세션 번호를 쓰는 대화 */
  private cliConversation(sessionId: string): string | undefined {
    for (const [id, state] of this.runningEntries()) {
      if (!state.cli || this.deleting.has(id) || !this.hasLead(id)) continue
      const lead = this.info(id)
      if (lead.account.provider === 'claude' && lead.providerSessionId === sessionId) return id
    }
    return undefined
  }
  async cliSession(id: string, sessionId: string, resumed = false, inputStarted = false): Promise<Conversation | undefined> {
    const state = this.runningFor(id), cli = state?.cli
    if (!state || !cli || !sessionId || this.deleting.has(id) || !this.hasLead(id)) return
    const source = this.refs.get(id)!
    if (source.sessionId === sessionId) {
      if (inputStarted) handoffInputStarted(this.userData, source.account, sessionId)
      return
    }
    const found = this.refs.getExact(sessionId)
    if (resumed || found) {
      // 공식 /resume은 기존 세션으로 이동한다. 출발 대화의 작업·기록·방은 그대로 둔다.
      const target = found ?? this.registerCliResume(source, sessionId)
      const running = this.state(target.id)
      const replaced = running.cli
      state.cli = undefined
      running.cli = cli
      this.aliases.link(cli.route, target.id)
      cli.fallback = undefined
      if (replaced) this.aliases.unlink(replaced.route)
      running.cancelled = true
      const opening = logOp('conversation', `cli resume ${source.id} -> ${target.id}`, async () => {
        if (replaced) await replaced.close?.()
        await this.closeLead(target.id, running, 'cli resume')
        await running.work
      }).finally(() => { if (cli.opening === opening) cli.opening = undefined })
      cli.opening = opening
      this.notify(source.id, { t: 'refresh' }, ++state.version)
      await opening
      await this.orchestra.launchMode(target.id, target.account.id, false, { provider: target.account.provider, sessionId })
      this.notify(target.id, { t: 'refresh' }, ++running.version)
      return this.toConversation(target)
    }
    logOpSync('conversation', `cli session ${source.id} -> ${sessionId}`, () => {
      const fallback = cli.fallback
      if (fallback) saveHandoffInstructions(this.userData, source.account, sessionId, fallback.instructions)
      this.followSession(cli.route, source.account, sessionId)
      this.orchestra.saveLaunchMode(sessionId, source.account.id, sessionId)
      if (fallback) {
        handoffInputStarted(this.userData, source.account, fallback.sessionId)
        cli.fallback = undefined
      }
      if (inputStarted) handoffInputStarted(this.userData, source.account, sessionId)
    })
  }
  private registerCliResume(source: Ref, sessionId: string): Ref {
    const now = Date.now()
    const ref: Ref = { id: sessionId, sessionId, projectId: source.projectId, cwd: source.cwd, account: source.account,
      title: t('ai:chat'), needsTag: false, createdAt: now, updatedAt: now }
    this.aliases.redirect(sessionId, this.currentId(sessionId))
    this.aliases.unlink(sessionId)
    this.refs.set(sessionId, ref)
    return ref
  }
  /** CLI가 사용한 마지막 공식 세션을 한울에서 이어 쓴다. */
  leaveCli(id: string, routeOnly = false): void {
    const state = this.runningFor(id), cli = state?.cli
    if (!state || !cli) {
      if (routeOnly) this.orchestra.closeLeadServer(id)
      return
    }
    if (cli.opening) {
      void cli.opening.catch(() => undefined).then(() => this.leaveCli(id, routeOnly))
      return
    }
    const current = this.currentId(id)
    state.cli = undefined
    this.orchestra.closeLeadServer(cli.route)
    this.aliases.unlink(cli.route)
    log.info('conversation', `cli leave ${current}`)
    if (this.deleting.has(current) || this.stopping) return
    void this.refreshHistory(current, this.refs.get(current)?.sessionId ?? undefined)
      .then(() => this.notify(current, { t: 'refresh' }, ++state.version)).catch(e => log.warn('transcript', String(e)))
    this.notify(current, { t: 'refresh' }, ++state.version)
    if (state.pendingLead) { this.finishLeadRequest(current); return }
    try { this.warm(current) } catch (e) { log.warn('conversation', `cli leave warm ${current}: ${errMsg(e)}`) }
    this.drain(current)
  }
  /** CLI 화면 "새로 열기"에 붙일 팀 도구(결과는 이 대화로 온다) */
  teamServer(id: string) { this.info(id); return this.orchestra.leadServer(id) }
  /**
   * 대화의 리드 세션을 이어 연다. Codex는 첫 사용자 메시지 전에는 공식 기록(rollout)이 없어 이어 열 수 없다:
   * 공식 목록에 없는 세션이 "no rollout found"로 실패하면 새 세션을 열고(번호는 followSession이 따라감) 대화를 계속 쓴다.
   */
  private async resumeLead(id: string, lead: Lead): Promise<Session> {
    id = this.sessionRoute(id)
    const resumeId = lead.providerSessionId || undefined
    if (resumeId && pendingHandoffInstructions(this.userData, lead.account, resumeId)
      && (await officialSessionExists(this.db, lead.account, lead.cwd, resumeId)) === false) {
      const note = readHandoffInstructions(this.userData, lead.account, resumeId)
      log.info('conversation', `resume pending handoff ${resumeId}: no official history yet, opening a new session`)
      const session = await this.openLead(lead, this.aliases.resolve(id), undefined, id, false, note)
      await session.ready
      saveHandoffInstructions(this.userData, lead.account, session.sessionId, note)
      return session
    }
    try { return await this.openLead(lead, this.aliases.resolve(id), resumeId, id) }
    catch (e) {
      const note = resumeId ? readHandoffInstructions(this.userData, lead.account, resumeId) : ''
      const missing = /no rollout found/i.test(errMsg(e)) || (note && /no conversation found|no session found/i.test(errMsg(e)))
      if (!resumeId || !missing || (await officialSessionExists(this.db, lead.account, lead.cwd, resumeId)) !== false) throw e
      log.warn('conversation', `resume ${id} ${lead.account.provider} ${resumeId} has no official history yet (${errMsg(e)}): opening a new session`)
      const session = await this.openLead(lead, this.aliases.resolve(id), undefined, id, false, note)
      await session.ready
      if (note) saveHandoffInstructions(this.userData, lead.account, session.sessionId, note)
      return session
    }
  }
  private scheduleGuide(id?: string): string {
    if (!id) return ''
    const work = this.db.prepare(`SELECT p.schedule_id AS id,p.date FROM schedule_progress p
      JOIN messenger_rooms r ON r.id=p.room_id WHERE r.conversation_id=?`).get(this.currentId(id)) as { id: string; date: string } | undefined
    return work ? t('main:scheduleWorkGuide', work) : ''
  }

  /** 총괄 세션을 연다(있으면 이어 하기). 역할 안내는 새 대화와 똑같이 넣는다. */
  private async openLead(lead: { account: Account; cwd: string; model: string; effort?: string; title?: string }, rowId: string, resumeId?: string, conversationId?: string, separate = false, handoff?: string, prestart = false): Promise<Session> {
    const global = launchRules(this.db, lead.account)
    // 단독이면 팀 안내·일 맡기기 안내 없이 연다(대화 없는 미리 띄우기는 예전처럼)
    const resume = resumeId ? { provider: lead.account.provider, sessionId: resumeId } : undefined
    const mode = conversationId ? await this.orchestra.launchTeam(conversationId, lead.account.id, separate, resume, prestart) : undefined
    const workerImageInstruction = mode?.solo ? '' : 'When delegating work that needs a user-attached image to a Codex teammate, include its full path from [HANUL:attachments] in the task prompt.'
    const instructions = [leadInstructions(this.userData, mode?.solo, mode?.keep, mode?.phase, mode?.teammateId), workerImageInstruction, global, this.scheduleGuide(conversationId), handoff ?? (resumeId ? readHandoffInstructions(this.userData, lead.account, resumeId) : '')].filter(Boolean).join('\n\n')
    const instructionsFile = writeInstructions(this.userData, rowId, instructions)
    const session = await this.adapters[lead.account.provider].open({ acc: lead.account, cwd: lead.cwd, role: 'lead',
      conversationId, resumeId, title: lead.title, instructions, instructionsFile, mcpServers: conversationId ? [await this.orchestra.leadServer(conversationId, separate)] : [] })
    if (conversationId && !separate && (!resumeId || lead.account.provider === 'codex'))
      this.orchestra.saveLaunchMode(this.currentId(conversationId), lead.account.id, session.sessionId)
    session.onPendingChange?.(() => {
      if (!conversationId || this.runningFor(conversationId)?.session !== session || this.stopping) return
      this.notify(conversationId, { t: 'pendingInput' }, ++this.state(conversationId).version)
    })
    session.onFollowups?.(() => {
      if (!conversationId || this.runningFor(conversationId)?.session !== session || this.stopping) return
      this.notify(conversationId, { t: 'refresh' }, ++this.state(conversationId).version)
    })
    session.onRemoteControl?.(() => {
      if (conversationId && this.runningFor(conversationId)?.session === session && !this.stopping) {
        const state = this.state(conversationId)
        this.notify(conversationId, { t: 'refresh' }, ++state.version)
      }
    })
    const publishBackground = () => {
      const state = conversationId && this.runningFor(conversationId)
      if (conversationId && state && state.session === session && !this.stopping) this.publishLeadWork(conversationId, state)
    }
    session.onBackgroundChanged?.(publishBackground)
    session.onSubagents?.(() => {
      if (!conversationId || this.runningFor(conversationId)?.session !== session || this.stopping) return
      publishBackground()
      this.notify(conversationId, { t: 'refresh' }, ++this.state(conversationId).version)
    })
    session.onNotice?.(event => {
      if (!conversationId || this.runningFor(conversationId)?.session !== session || this.stopping) return
      const state = this.state(conversationId)
      if (event.kind === 'compaction/status') {
        const compacting = event.text === 'compacting' ? session : undefined
        if (state.compactingSession === compacting) return
        state.compactingSession = compacting
        log.info('conversation', `Claude compaction ${compacting ? 'started' : 'ended'} ${this.currentId(conversationId)}`)
        this.notify(conversationId, { t: 'pendingInput' }, ++state.version)
        return
      }
      if (event.kind === 'remote-control/ended_elsewhere') {
        // 같은 공식 세션을 다른 곳이 넘겨받았다: 이 실행을 닫는다(다음 입력 때 공식 세션을 다시 이어 연다)
        log.info('conversation', `lead ${this.currentId(conversationId)} pid=${session.pid ?? '-'} ended elsewhere: closing this run`)
        void logOp('conversation', `close run ended elsewhere ${this.currentId(conversationId)}`, () => this.closeLead(conversationId, state, 'run ended elsewhere'))
          .catch(e => log.warn('conversation', `close ended elsewhere ${conversationId}: ${errMsg(e)}`))
        return
      }
      if (event.kind === 'remote-control' || event.kind === 'remote-control/active') {
        this.addNotice(conversationId, null, noticeLine(event), event.kind, event.kind === 'remote-control/active')
        this.notify(conversationId, { t: 'refresh' }, ++state.version)
        return
      }
      state.progress = noticeLine(event)
      if (!state.active) {
        this.addNotice(conversationId, null, state.progress, event.kind)
        this.notify(conversationId, { t: 'refresh' }, ++state.version)
      } else this.notify(conversationId, event, ++state.version)
    })
    onClaudeInputSettled(session, event => {
      if (!conversationId || this.stopping) return
      const state = this.runningFor(conversationId)
      if (state?.session !== session) return
      const awaitingInput = !!state.firstUserEchoId
      if (!this.settlePendingSends(conversationId, state, event.ids)) return
      this.notify(conversationId, { ...event, pendingSends: pendingTexts(state) }, ++state.version)
      if (awaitingInput && !state.firstUserEchoId) this.publishLeadWork(conversationId, state)
      this.finishLeadRequest(conversationId)
    })
    session.onHistoryChanged?.(() => {
      // 턴 밖에서 공식 기록이 바뀜(Codex 압축·되돌리기): 그 세션을 다시 읽는다
      if (!conversationId || this.runningFor(conversationId)?.session !== session) return
      void this.refreshHistory(conversationId, session.sessionId).then(() => {
        const state = this.runningFor(conversationId)
        if (state?.session !== session) return
        this.pruneItems(conversationId)
        this.notify(conversationId, { t: 'refresh' }, ++state.version)
      }).catch(e => log.warn('transcript', `history changed ${this.currentId(conversationId)}: ${errMsg(e)}`))
    })
    let sessionId = session.sessionId
    Object.defineProperty(session, 'sessionId', { enumerable: true, configurable: true,
      get: () => sessionId,
      set: (value: string) => {
        if (value === sessionId) return
        sessionId = value
        if (conversationId && this.runningFor(conversationId)?.session === session)
          this.followSession(conversationId, lead.account, value)
      }
    })
    return session
  }
  private watchLeadTurns(id: string, session: Session): void {
    session.onTitle?.(title => {
      const state = this.runningFor(id)
      const ref = this.refs.get(id)
      if (state?.session !== session || !ref || this.stopping) return
      if (ref.sessionId) sessionService(this.db).invalidate?.(ref.account, ref.cwd, ref.sessionId, 'official name updated')
      if (title) {
        state.needsInitialTitle = false
        this.updateTitle(ref, title)
      } else this.notify(id, { t: 'refresh' }, ++state.version)
    })
    session.onUnsolicited?.(stream => {
      if (this.stopping) return
      const state = this.runningFor(id)
      if (state?.session !== session || this.deleting.has(id)) return
      if (state.active && state.preparingSend && !state.unsolicitedStream) {
        state.unsolicitedStream = stream
        return
      }
      const previous = this.runningFor(id)?.work
      let ready: () => void = () => undefined
      const waiting = new Promise<void>(resolve => { ready = resolve })
      state.unsolicitedReady = waiting
      const work = (async () => {
        await previous
        if (state.session !== session || this.stopping || this.deleting.has(id)) return
        state.active = true; state.leadTurnEnded = false; state.cancelled = false; state.thinking = ''; state.progress = ''; state.startedAt = Date.now(); state.requestId = undefined
        events.emit('turn.started', { conversationId: this.currentId(id) })
        this.publishLeadWork(id, state)
        this.notify(id, { t: 'refresh' }, ++state.version)
        // 한울을 거치지 않은 입력(폰 등)은 사용자 메시지 되돌림이 없다: 공식 기록에서 방금 들어온 메시지를 읽어 진행 카드 자리로 쓴다
        const before = new Set(this.chatMessages(id).filter(m => m.role === 'user').map(m => m.id))
        void this.refreshHistory(id, session.sessionId).then(() => {
          if (!state.active || state.unsolicitedTurn !== work || state.requestId) return
          // 턴 전에 없던 사용자 메시지만(기록에 아직 없으면 되돌림·다음 기록 읽기를 기다린다)
          state.requestId = this.chatMessages(id).findLast(m => m.role === 'user' && !before.has(m.id))?.id
          log.info('conversation', `unsolicited turn ${this.currentId(id)}: card anchor ${state.requestId ?? 'none'} from official history`)
          this.pruneItems(id)
          this.notify(id, { t: 'refresh' }, ++state.version)
        }).catch(e => log.warn('conversation', `unsolicited turn ${id} history: ${errMsg(e)}`))
        const turn = this.turn(id, '', this.info(id), state, [], undefined, stream)
        if (state.unsolicitedReady === waiting) state.unsolicitedReady = undefined
        ready()
        await turn
      })().finally(() => {
        if (state.unsolicitedTurn === work) state.unsolicitedTurn = undefined
        if (state.unsolicitedReady === waiting) state.unsolicitedReady = undefined
        ready()
      })
      state.unsolicitedTurn = work
      this.track(id, work)
    })
  }
  private async turn(id: string, text: string, info: Lead, state: Running, images: ImageInput[] = [], onStart?: (error?: Error) => void, unsolicited?: AsyncIterable<AiEvent>, userMessageId?: string, synthetic = false, ideContext?: CodexIdeContext): Promise<void> {
    state.preparingSend = !unsolicited
    state.responded = false; state.delivered = false
    let receivedContext = false
    state.suggestion = undefined
    let acceptInput = () => {}
    state.inputReady = new Promise<void>(resolve => { acceptInput = resolve })
    let status: 'done' | 'error' | 'cancelled' = 'done'
    let errorMessage = ''
    // 이번 턴의 마지막 답변(완료 알림에 쓴다). 답변 글이 없는 턴이면 없음
    let answer: string | undefined
    let checkedLate = false
    // 명령 출력 조각은 공식 앱처럼 50ms씩 모아 한 번에 화면으로 보낸다
    const outputs = new Map<string, string>()
    let outputTimer: ReturnType<typeof setTimeout> | undefined
    const flushOutputs = () => {
      clearTimeout(outputTimer)
      outputTimer = undefined
      for (const [itemId, text] of outputs) {
        const event = { t: 'toolOutput' as const, id: itemId, text, append: true }
        state.items = applyTranscriptEvent(state.items, event, info.account.id, info.account.provider)
        this.notify(id, event, ++state.version)
      }
      outputs.clear()
    }
    const liveClaude = () => info.account.provider === 'claude' && state.session?.alive?.() === true
    // AI가 준 세션 번호를 따라간다(대화 번호 = 리드 세션 id). DB에는 두지 않는다
    const persistSession = () => { if (state.session?.sessionId) this.followSession(id, info.account, state.session.sessionId) }
    try {
      await logOp('conversation', `turn ${id}`, async () => {
        checkedLate = isDefaultHome(info.account) && !!this.providerStates.get(info.account.provider)?.checking
        await this.readyForChat(info.account.provider, info.account)
        await state.opening
        if (state.session?.alive?.() === false) await this.closeLead(id, state, 'process exited while idle', userMessageId)
        else if (state.session?.loginChanged?.()) await this.closeLead(id, state, 'login changed', userMessageId)
        if (state.session) turnTiming.getStore()?.mark('process-ready')
        if (!state.session) {
          state.session = await this.resumeLead(id, this.info(id))
          persistSession()
          this.watchLeadTurns(id, state.session)
        }
        await this.refreshSettings(id)
        if (!state.session.permissionModeFromEvent) await syncSessionPermission(info.account, state.session)
        state.session.onPermission(request => {
          const ask = () => {
            if (state.cancelled || this.stopping || !state.active) return Promise.resolve(this.permissions.deny(request, 'lead inactive', this.currentId(id)))
            persistSession()
            return this.permissions.request(request, this.currentId(id))
          }
          return state.unsolicitedReady ? state.unsolicitedReady.then(ask) : ask()
        })
        if (state.cancelled || this.stopping) return
        const delivery = imageDelivery(text, images, images.length ? await this.adapters[info.account.provider].supportsImages?.(info.account, info.model) ?? true : true)
        if (delivery.notice) { this.addNotice(id, null, delivery.notice, 'worker-delivery'); this.notify(id, { t: 'refresh' }, ++state.version) }
        text = delivery.text
        // '/' commands must remain at the start of the message.
        let confirmMode: (() => void) | undefined
        const turnNote = info.account.provider === 'codex' && !unsolicited && !state.unsolicitedStream && !text.trimStart().startsWith('/')
          ? await this.orchestra.leadNote(id, confirm => { confirmMode = confirm }) : undefined
        const session = state.session
        const startedAt = state.startedAt
        if (state.cancelled || this.stopping || this.deleting.has(id)) return
        if (!unsolicited) session.onPromptSuggestion?.(suggestion => {
          if (state.session !== session || state.startedAt !== startedAt || state.switching || state.cancelled || this.stopping || this.deleting.has(id)) return
          state.suggestion = suggestion
          this.notify(id, { t: 'suggestion', text: suggestion }, ++state.version)
          if (info.account.provider === 'claude') log.info('claude', 'prompt_suggestion published to chat')
        })
        const incoming = unsolicited ?? state.unsolicitedStream
        state.unsolicitedStream = undefined
        // 워커 결과는 사용자 말이 아닌 입력(synthetic)으로 보낸다(Claude 공식 isSynthetic, Codex는 무시)
        const input: LeadInput = {
          ...(delivery.images.length ? { images: delivery.images } : {}),
          ...(userMessageId ? { userMessageId } : {}),
          ...(synthetic ? { synthetic } : {})
        }
        const options = info.account.provider === 'claude' || incoming ? this.leadInput(id, text, input) : {
          ...input, ...(turnNote ? { note: turnNote } : {}), ...(ideContext ? { ideContext } : {})
        }
        if (synthetic) log.info('conversation', `worker delivery sending as synthetic input ${id}`)
        if (!unsolicited && incoming) await (session as Session & ActiveInputSession).enqueue(text, options)
        state.preparingSend = false
        // Claude는 받은 글을 되돌려줄 때 확정된다. Codex·명령·다른 답에 이어 넣은 글은 보내면 들어간 것으로 본다
        state.delivered = info.account.provider !== 'claude' || !!incoming || text.trimStart().startsWith('/')
        const stream = (incoming ?? session.send(text, Object.keys(options).length ? options : undefined))[Symbol.asyncIterator]()
        const first = stream.next()
        // Keep consuming the normal event stream even if the provider rejects the queued start.
        if (onStart || confirmMode) {
          const completeStart = onStart
          const acknowledge = session.waitForTurnStart?.()
          if (acknowledge) void acknowledge.then(() => {
            confirmMode?.()
            completeStart?.()
          }, error => completeStart?.(new Error(errMsg(error))))
          else completeStart?.()
          onStart = undefined
        }
        acceptInput()
        const streamEvents = async function* () { let next = await first; while (!next.done) { yield next.value; next = await stream.next() } }
        const leadIds = new Set<string>()
        const acknowledgedInputs = new Set<string>()
        for await (const event of streamEvents()) {
          if (event.t === 'toolOutput' && event.append && info.account.provider === 'codex') {
            outputs.set(event.id, (outputs.get(event.id) ?? '') + event.text)
            outputTimer ??= setTimeout(flushOutputs, 50)
            continue
          }
          flushOutputs()
          // 멈추거나 실패해서 온 끝 알림은 응답이 아니다
          if (receivedTypes.has(event.t) || event.t === 'done' && !state.cancelled) state.responded = true
          turnTiming.getStore()?.mark('first-event')
          if (event.t === 'text') turnTiming.getStore()?.mark('first-text')
          persistSession()
          if (event.t === 'notice' && event.kind === 'thread/fork' && event.detail) {
            const thread = JSON.parse(event.detail)
            const original = this.refs.get(id)!
            const now = Date.now()
            const ref: Ref = { ...original, id: thread.id, sessionId: thread.id, title: thread.name || original.title, createdAt: now, updatedAt: now, needsTag: false }
            this.refs.set(ref.id, ref)
            event.detail = JSON.stringify(this.toConversation(ref))
            events.emit('conversation.created', { conversationId: ref.id })
          }
          if (event.t === 'notice' && event.kind === 'mcp/status') this.addNotice(id, info.account.id, event.text, event.kind)
          if (event.t === 'usage') this.accounts.rememberUsage(info.account.id, event.usage)
          if (event.t === 'done' && !state.cancelled) this.accounts.unblock(info.account.id)
          if (event.t === 'error' && event.blocked) this.accounts.block(info.account.id, event.blocked)
          if (event.t === 'context') { receivedContext = true; state.context = event.context }
          const awaitingInput = !!state.firstUserEchoId
          const inputConfirmed = state.firstInputConfirmed
          if (event.t === 'user') {
            if (event.id === userMessageId || event.clientId === userMessageId) state.delivered = true
            event.display = this.applyEcho(id, state, info.account, event, acknowledgedInputs, !!incoming)
            event.pendingSends = pendingTexts(state)
            event.requestId = state.requestId
          }
          if (event.t === 'inputSettled') {
            this.settlePendingSends(id, state, event.ids)
            event.pendingSends = pendingTexts(state)
          }
          if (event.t === 'text' || event.t === 'reply' || event.t === 'activity') {
            leadIds.add(event.id)
            state.items = applyTranscriptEvent(state.items, event, info.account.id, info.account.provider)
            if (event.t !== 'activity') {
              const said = state.items.findLast(item => item.id === event.id)?.text
              if (said?.trim()) answer = said
            }
            if (event.t === 'activity' && event.activity.status === 'completed' && event.activity.diffs?.length)
              log.debug('conversation', `official file changes ${info.account.provider} ${event.id}: ${event.activity.diffs.length}`)
          }
          if (event.t === 'done') {
            state.items = state.items.filter(item => item.role !== 'lead' || item.text.trim())
            const last = state.items.findLast(item => leadIds.has(item.id) && (item.role === 'lead' || item.role === 'activity'))
            if (last && typeof event.elapsedMs === 'number' && Number.isFinite(event.elapsedMs) && event.elapsedMs >= 0) last.elapsedMs = event.elapsedMs
            if (last && event.turnStatus) last.turnStatus = event.turnStatus
          }
          if (event.t === 'thinking') state.thinking = (state.thinking + (event.section && state.thinking ? '\n\n' : '') + event.delta).slice(-20000)
          if (event.t === 'toolOutput' || event.t === 'diff' || event.t === 'todos' || event.t === 'subagent') continue
          if (event.t === 'tool') {
            state.progress = event.phase === 'start' ? t('ai:working', { name: event.name }) : ''
            events.emit('tool.used', { conversationId: this.currentId(id), name: event.name, phase: event.phase })
          }
          // 진행 알림(압축·재시도·모델 변경·경고): '생각 중' 대신 진행 줄에 AI가 준 값 그대로 보인다
          if (event.t === 'notice') { state.progress = noticeLine(event); log.info('conversation', `notice ${event.kind} ${id}`) }
          if (event.t === 'error') {
            if (!liveClaude()) state.pendingSends = []
            // 사용자가 멈춘 답의 끝은 오류가 아니다
            if (state.cancelled) break
            status = 'error'; errorMessage = event.code === 'not_logged_in' ? t('ai:loginExpired') : event.message
            if (event.code !== 'not_logged_in' && checkedLate) {
              const problem = await this.providerProblem(info.account.provider).catch(() => undefined)
              if (problem) { log.info('conversation', `turn ${id} failed before startup check finished; check says: ${problem}`); errorMessage = problem }
            }
            this.notify(id, { ...event, message: errorMessage }, ++state.version)
            break
          }
          this.notify(id, event, ++state.version)
          if ((awaitingInput && !state.firstUserEchoId) || inputConfirmed !== state.firstInputConfirmed) {
            log.info('conversation', `input ${state.firstInputConfirmed ? 'confirmed' : 'settled without echo'} ${id} provider=${info.account.provider} event=${event.t}`)
            this.publishLeadWork(id, state)
          }
        }
      })
    } catch (e) {
      if (!liveClaude()) state.pendingSends = []
      status = 'error'; errorMessage = e instanceof Error ? e.message : String(e)
      const event = aiError(errorMessage)
      if (checkedLate) {
        const problem = await this.providerProblem(info.account.provider).catch(() => undefined)
        if (problem) { log.info('conversation', `turn ${id} failed before startup check finished; check says: ${problem}`); errorMessage = problem }
      }
      this.notify(id, { ...event, message: errorMessage }, ++state.version)
    } finally {
      flushOutputs()
      state.leadTurnEnded = true
      this.publishLeadWork(id, state)
      onStart?.(new Error(errorMessage || t('ai:turnFailed')))
      const finish = async (step: string, fn: () => unknown) => {
        try { await fn() } catch (e) { log.error('conversation', `finish ${id} ${step}: ${String(e)}`) }
      }
      await finish('persist', persistSession)
      await finish('settings', () => this.refreshSettings(id))
      // 턴이 끝났다는 공식 알림 뒤: 그 세션의 공식 기록을 반드시 다시 읽고, 기록에 들어간 항목은 기록 것으로 바꾼다
      await finish('history', () => this.refreshHistory(id, state.session?.sessionId || this.info(id).providerSessionId || undefined))
      state.newCodexConversation = false
      this.pruneItems(id)
      const ref = this.refs.get(id)
      if (ref?.handoffTitle === 'sync' && ref.sessionId && !pendingHandoffInstructions(this.userData, ref.account, ref.sessionId)) {
        const service = sessionService(this.db)
        if (service.rename) await finish('handoff title', async () => {
          await service.rename!(ref.account, ref.sessionId!, ref.cwd, ref.title)
          ref.handoffTitle = undefined
        })
      }
      await finish('permissions', () => { if (state.session) this.permissions.denySession(state.session.sessionId) })
      await finish('updated', () => this.touch(id))
      // 턴이 끝나 공식 세션이 바뀌었다: 그 전에 읽어 둔 목록(새 세션이 아직 없을 수 있음)을 버린다
      await finish('list', () => { const ref = this.refs.get(id); if (ref?.sessionId) sessionService(this.db).invalidate?.(ref.account, ref.cwd, ref.sessionId, `turn ${status}`) })
      // 첫 턴이 끝나 공식 기록이 생긴 뒤 한울 리드 표시를 붙인다(실행 중인 세션에는 붙이지 않는다)
      await finish('tag', () => this.tagIfNeeded(id))
      if (errorMessage) await finish('error', () => this.addNotice(id, info.account.id, errorMessage, 'turn-error'))
      if (state.cancelled) status = 'cancelled'
      state.lastStatus = status
      const claims = state.toolClaims
      state.toolClaims = undefined
      for (const message of claims ?? []) {
        if (status === 'done') { this.toolDelivered.add(message); this.removePending(id, message) }
        else log.info('conversation', `worker delivery kept ${this.currentId(id)} task=${message.task.id}: tool turn ${status}`)
      }
      if (state.preparingSend && userMessageId) this.settlePendingSends(id, state, [userMessageId])
      const keepPending = liveClaude() && !!state.pendingSends?.length
      if (state.session?.alive?.() === false || this.stopping || this.deleting.has(id)) {
        const reason = this.stopping ? 'app quit' : this.deleting.has(id) ? 'delete conversation' : 'process exited'
        await finish('close', () => this.closeLead(id, state, reason))
      }
      if (!liveClaude()) state.pendingSends = []
      else if (keepPending) log.info('conversation', `Claude turn ended ${id}: ${state.pendingSends?.length} inputs still pending`)
      state.preparingSend = false; state.unsolicitedStream = undefined
      state.active = false; state.firstUserEchoId = undefined; state.firstInputConfirmed = undefined; acceptInput(); state.inputReady = undefined; state.thinking = ''; state.progress = ''; state.requestId = undefined
      await finish('event', () => events.emit('turn.finished', { conversationId: this.currentId(id), status, ...(answer ? { answer } : {}) }))
      if (status === 'done') this.loginConfirmed(info.account)
      await finish('idle', () => this.notify(id, { t: 'idle' }, ++state.version))
      const session = state.session
      const startedAt = state.startedAt
      if (status === 'done' && session?.readContext && (!receivedContext || info.account.provider === 'claude')) {
        void session.readContext().then(context => {
          if (!context && info.account.provider === 'claude' && state.context) context = { usedTokens: state.context.usedTokens, maxTokens: state.context.maxTokens }
          if (!context || state.session !== session || state.startedAt !== startedAt || state.switching) return
          state.context = context
          this.notify(id, { t: 'context', context }, ++state.version)
        }).catch(e => log.warn('conversation', `context ${id}: ${errMsg(e)}`))
      }
    }
  }
  /**
   * 리드 바꾸기 (요약 없음, PLAN 2장). 답변 중이면 거절한다(기다리거나 중지한 뒤).
   * 지금 리드를 닫고 → 그 세션의 공식 위치를 찾아 → 새 리드 공식 지시문에 "이제 리드이고 직전 대화는 이 세션에 있다(필요할 때 최근 것부터 읽어라)"를
   * 머리 JSON(previous)과 함께 보낸다. 성공하면 대화 번호가 새 리드 세션으로 바뀐다(DB에 저장하는 것 없음). 바로 돌아오고 진행과 결과는 대화 이벤트로 알린다. 실패하면 리드는 그대로 둔다.
   */
  private finishLeadRequest(id: string): void {
    const state = this.runningFor(id), request = state?.pendingLead
    // Claude가 받아 둔 글이 남았으면 그 답까지 끝난 뒤 바꾼다
    if (!state || !request || state.active || state.work || state.pendingSends?.length || state.cli || this.stopping || this.deleting.has(id)) return
    state.pendingLead = undefined
    try { this.switchLead(id, request.provider, request.model, request.accountId) }
    catch (error) { this.addNotice(id, null, errMsg(error), 'lead-switch'); this.notify(id, { t: 'refresh' }, ++state.version) }
  }
  async cliTurnEnded(id: string, close: () => Promise<void>): Promise<void> {
    const current = this.currentId(id)
    const state = this.runningFor(current)
    if (!state?.pendingLead) return
    await close() // 종료 방식과 관계없이 leaveCli에서 예약을 확정한다
  }
  private switchTarget(id: string, provider: Provider, accountId?: string): Account {
    const to = this.accountForLead(provider, accountId)
    if (to.id === this.refs.get(id)?.account.id) throw new Error(t('ai:sameLead', { name: accountId ? to.name : providerName(provider) }))
    return to
  }
  switchLead(id: string, provider: Provider, model: string, accountId?: string, waitForSwitch = false): Promise<string> | void {
    if (this.stopping) throw new Error(t('ai:shuttingDown'))
    const current = this.runningFor(id)
    if (current?.active && !current.switching) throw new Error(t('ai:waitReply'))
    this.busy(id)
    if (typeof model !== 'string' || !model) throw new Error(t('ai:chooseModel'))
    const to = this.switchTarget(id, provider, accountId)
    if (!this.hasLead(id)) return this.adoptLead(id, to, model, waitForSwitch)
    this.logRemoteSnapshot(`switchLead ${id} start`)
    const cutoff = Date.now()
    const from = this.info(id)
    const targetName = accountId ? to.name : providerName(provider)
    const route = randomUUID()
    this.aliases.link(route, this.currentId(id))
    let state = this.state(route)
    const remoteEnabled = state.remoteBeforeCli || (from.account.provider === 'codex' ? ['connected', 'connecting'].includes(state.session?.remoteControl?.state.status ?? '') : state.session?.remoteControl?.state.status === 'connected')
    const queuedCount = from.account.provider === 'codex' ? state.session?.followups?.().items.length ?? 0 : 0
    this.beginLeadTransition(route, state, from.account.provider, provider, cutoff)
    let settle = () => {}
    state.leadSwitch = { from: from.account.id, to: to.id, settled: new Promise<void>(resolve => { settle = resolve }) }
    let failure: string | undefined
    const work = (async () => {
      try {
        await logOp('conversation', `switch lead ${id} ${from.account.provider}:${from.account.id} -> ${provider}:${to.id} (${model})`, async () => {
          await logOp('conversation', `switch lead ${id} check model`, () => this.checkModel(provider, model, to))
          await logOp('conversation', `switch lead ${id} close previous`, () => this.closeLead(route, state, 'switch lead'))
          const previous = await logOp('conversation', `switch lead ${id} read previous`, () => this.readPrevious(this.info(route)))
          if (state.cancelled || this.stopping) throw new Error(t('ai:switchStopped'))
          const transitionTime = (now: Date) => {
            const [month, day, hour, minute] = [now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes()]
              .map(value => String(value).padStart(2, '0'))
            return `${month}/${day} ${hour}:${minute}`
          }
          const stamp = remoteEnabled && provider === 'claude' ? transitionTime(new Date()) : undefined
          const title = stamp ? t('ai:transition', { stamp, provider: providerName(provider) }) : undefined
          await this.handoff(route, from, { account: to, cwd: from.cwd, model, title }, previous, state, cutoff)
          settle()
          state = this.state(route)
          state.remoteBeforeCli = false
          if (queuedCount) this.addNotice(this.currentId(route), null, t('ai:queuedPrevious', { count: queuedCount }), 'lead-switch')
          const remote = state.session?.remoteControl
          let remoteStatus: 'connected' | 'connecting' | undefined
          if (remoteEnabled) {
            try {
              if (!remote || remote.available === false) throw new Error(t('ai:remoteUnavailable'))
              if (!['connected', 'connecting'].includes(remote.state.status)) await logOp('conversation', `handoff ${this.currentId(route)} remote control`, () => remote.toggle())
              if (!['connected', 'connecting'].includes(remote.state.status)) throw new Error(remote.state.error || t('ai:remoteFailed'))
              const nextId = this.currentId(route)
              const now = new Date()
              const notice = `${stamp ?? transitionTime(now)} Lead switched to ${providerName(provider)}. Confirm the switch in one line.`
              state.startedAt = now.getTime()
              const userMessageId = provider === 'claude' ? randomUUID() : undefined
              state.pendingSends = [{ text: notice, userMessageId }]
              await turnTiming.run(new TurnTiming(`${provider} lead ${nextId} remote handoff`), () => this.turn(nextId, notice, this.info(nextId), state, [], undefined, undefined, userMessageId))
              const status = remote.state.status
              if (status !== 'connected' && status !== 'connecting') throw new Error(remote.state.error || t('ai:remoteFailed'))
              remoteStatus = status
            } catch (error) {
              log.warn('conversation', `handoff ${this.currentId(route)} remote control: ${errMsg(error)}`)
              this.addNotice(this.currentId(route), null, `Remote Control: ${errMsg(error)}`, 'remote-handoff')
            }
          }
          this.addNotice(this.currentId(route), null, accountId ? t('ai:newLead', { name: targetName }) : t('ai:switched', { name: targetName }), 'lead-switch')
          // 원격이 켜진 채 바꿨을 때: 폰에서 이어지는 곳과 이전 대화에서 이어 갈 때의 충돌 주의
          if (remoteStatus === 'connected') this.addNotice(this.currentId(route), null, t('ai:remoteContinues', { provider: providerName(provider) })
            + (from.account.provider === 'codex' ? t('ai:remotePrevious') : ''), 'remote-handoff')
          if (remoteStatus === 'connecting') this.addNotice(this.currentId(route), null, t('ai:remoteConnecting'), 'remote-handoff')
        })
      } catch (e) {
        const message = t('ai:switchFailed', { provider: providerName(from.account.provider), error: errMsg(e) })
        failure = message
        this.addNotice(route, null, message, 'lead-switch')
        this.notify(route, { t: 'error', code: 'other', message }, ++state.version)
        if (waitForSwitch) throw new Error(message)
      } finally {
        state = this.state(route)
        this.endLeadTransition(route, state, failure)
        state.leadSwitch = undefined
        settle()
        this.logRemoteSnapshot(`switchLead ${id} end`)
      }
    })()
    this.track(route, work)
    if (waitForSwitch) return work.then(() => this.currentId(route))
  }
  /** 열린 대화이고 그 리드 계정이 아직 있는지 */
  private hasLead(id: string): boolean {
    const ref = this.refs.get(id)
    return !!ref && !!this.db.prepare('SELECT 1 FROM accounts WHERE id=?').get(ref.account.id)
  }
  /** 리드 계정이 지워진 대화: 새 리드에게는 계정이 지워졌다는 것만 알린다(직전 기록은 그 설정 폴더가 남아 있으면 화면에서 계속 읽힌다) */
  private adoptLead(id: string, to: Account, model: string, waitForSwitch: boolean): Promise<string> | void {
    const row = this.refs.get(id)
    if (!row) throw new Error(t('ai:chatMissing'))
    const { provider } = to
    const route = randomUUID()
    this.aliases.link(route, this.currentId(id))
    let state = this.state(route)
    this.beginLeadTransition(route, state, row.account.provider, provider)
    let failure: string | undefined
    const work = (async () => {
      try {
        await logOp('conversation', `adopt lead ${id} -> ${provider}:${to.id} (${model})`, async () => {
          await logOp('conversation', `adopt lead ${id} check model`, () => this.checkModel(provider, model, to))
          await logOp('conversation', `adopt lead ${id} close previous`, () => this.closeLead(route, state, 'adopt lead'))
          const previous: Previous = { lead: { provider: row.account.provider, sessions: [], accountRemoved: true }, lastSessionId: row.sessionId }
          await this.handoff(route, null, { account: to, cwd: row.cwd, model }, previous, state)
        })
      } catch (e) {
        const message = t('ai:replacementFailed', { provider: providerName(row.account.provider), error: errMsg(e) })
        failure = message
        this.addNotice(route, null, message, 'lead-adopt')
        this.notify(route, { t: 'error', code: 'other', message }, ++state.version)
        if (waitForSwitch) throw new Error(message)
      } finally {
        state = this.state(route)
        this.endLeadTransition(route, state, failure)
      }
    })()
    this.track(route, work)
    if (waitForSwitch) return work.then(() => this.currentId(route))
  }
  /**
   * 직전 리드의 공식 세션만 확인한다. 첫 입력 전에도 전환 지시문이 있으면 이전 연결을 잇는다.
   */
  private async readPrevious(from: Lead): Promise<Previous> {
    if (!from.providerSessionId) return { lead: null, lastSessionId: null }
    const found = await findSession(this.db, from.account, from.cwd, from.providerSessionId)
    if (found === undefined) throw new Error(t('ai:leadSessionFailed'))
    if (!found && !readHandoffInstructions(this.userData, from.account, from.providerSessionId)) { log.info('conversation', `switch lead: ${from.providerSessionId} has no official history yet, no previous conversation`); return { lead: null, lastSessionId: null } }
    const location = sessionLocation(from.account, from.cwd, from.providerSessionId, found?.path)
    return { lead: { provider: from.account.provider, sessions: [location], accountRemoved: false }, lastSessionId: from.providerSessionId,
      lookup: { accountId: from.account.id, sessionId: from.providerSessionId, info: found } }
  }
  /** 로그용: 열려 있는 Claude 대화마다 Remote Control 상태·프로세스 번호(다른 대화의 연결이 끊기는 버그 추적) */
  private logRemoteSnapshot(when: string): void {
    const rows = [...this.runningEntries()].filter(([, s]) => s.session?.remoteControl).map(([cid, s]) => `${cid}:${s.session?.remoteControl?.state.status}:pid=${s.session?.pid ?? '-'}`)
    log.info('conversation', `remote snapshot ${when} [${rows.join(' ')}]`)
  }
  private async closeLead(id: string, state: Running, reason: string, nextInputId?: string): Promise<void> {
    this.logRemoteSnapshot(`closeLead ${id} start reason=${reason}`)
    await state.opening
    const session = state.session
    const ref = this.refs.get(id)
    const { subagents: activeAgents, background } = this.leadWork(id)
    const subagents = session?.subagents?.()
    if (session?.sessionId && ref && subagents?.size) {
      const key = subagentSessionKey(ref.account.id, session.sessionId)
      state.closedSubagents ??= new Map()
      const settled = new Map(state.closedSubagents.get(key))
      for (const [agent, status] of subagents) settled.set(agent, status === 'started' ? 'interrupted' : status)
      state.closedSubagents.set(key, settled)
      state.items = state.items.map(item => item.activity && !item.sessionId ? { ...item, sessionId: session.sessionId } : item)
    }
    state.session = undefined
    if (ref?.account.provider === 'claude' && state.pendingSends?.length) {
      // 유휴 중 끝난 세션을 교체할 때 새 세션에 보낼 첫 입력은 남긴다.
      state.pendingSends = state.pendingSends.filter(send => nextInputId && send.userMessageId === nextInputId)
      if (!this.stopping) this.notify(id, { t: 'pendingInput' }, ++state.version)
    }
    state.context = undefined
    state.suggestion = undefined
    if (session) {
      this.permissions.denySession(session.sessionId)
      if (activeAgents || background) this.publishLeadWork(id, state)
      if (subagents?.size && !this.stopping) this.notify(id, { t: 'refresh' }, ++state.version)
      await session.close(reason)
    }
    this.logRemoteSnapshot(`closeLead ${id} done`)
  }
  /**
   * 새 리드 세션의 공식 지시문에 직전 세션 위치(previous)를 넣고 준비되면 전환한다. 성공해야 대화의 리드를 바꾼다:
   * 대화 번호가 새 리드 세션 id로 바뀐다(rekey). 직전 세션은 공식 목록에 그대로 남고, 화면은 보존한 지시문(예전 기록은 첫 입력)의 연결을 따라 위에 보인다.
   * 새 리드 세션은 열어 둔 채 이어 쓴다.
   */
  private async handoff(id: string, from: Lead | null, to: { account: Account; cwd: string; model: string; title?: string }, previous: Previous, state: Running, cutoff?: number): Promise<void> {
    const instructions = handoffInstructions(handoffMessage(previous.lead, to.account.provider), cutoff)
    const session = await logOp('conversation', `handoff ${this.currentId(id)} open ${to.account.provider}`, () => this.openLead(to, `${this.currentId(id)}-handoff`, undefined, id, true, instructions)).catch(e => {
      this.orchestra.closeLeadServer(id)
      throw e
    })
    let providerSessionId = ''
    try {
      session.onPermission(async request => this.permissions.deny(request, 'lead handoff', this.currentId(id)))
      await logOp('conversation', `handoff ${this.currentId(id)} wait ready`, () => withTimeout(Promise.resolve(session.ready), this.handoffTimeoutMs, () => { void session.close() }, t('ai:leadTimeout')))
      providerSessionId = session.sessionId
      if (!providerSessionId) throw new Error(t('ai:missingLeadId'))
      if (state.cancelled || this.stopping) throw new Error(t('ai:switchStopped'))
      this.orchestra.saveLaunchMode(id, to.account.id, providerSessionId)
      this.permissions.denySession(session.sessionId)
      saveHandoffInstructions(this.userData, to.account, providerSessionId, instructions)
      const fromId = this.currentId(id)
      const ref: Ref = { ...this.refs.get(fromId)!, id: providerSessionId, account: to.account, cwd: to.cwd,
        sessionId: providerSessionId, needsTag: to.account.provider === 'claude', updatedAt: Date.now(), handoffTitle: to.title ? 'keep' : 'sync' }
      const next: Running = { session, active: true, switching: true, cancelled: false, progress: state.progress, leadTransition: state.leadTransition, leadSwitch: state.leadSwitch,
        version: state.version, thinking: '', items: [], closedSubagents: state.closedSubagents, lastTurn: state.lastTurn, work: state.work }
      logOpSync('conversation', `handoff ${fromId} attach ${providerSessionId}`, () => this.rekey(fromId, providerSessionId, { ref, state: next, route: id }))
      this.watchLeadTurns(id, session)
    } catch (e) {
      this.permissions.denySession(session.sessionId)
      await session.close().catch(error => log.warn('conversation', `handoff close ${id}: ${errMsg(error)}`))
      this.orchestra.closeLeadServer(id)
      throw e
    }
    try { await logOp('conversation', `handoff ${providerSessionId} read history`, () => this.refreshHistory(id, providerSessionId, false, previous.lookup)) }
    catch (e) {
      log.warn('conversation', `lead changed ${id}, history read failed: ${errMsg(e)}`)
      this.addNotice(id, null, t('ai:switchedHistoryFailed'), 'lead-switch')
    }
    try { await logOp('conversation', `handoff ${providerSessionId} tag`, () => this.tagIfNeeded(id)) } catch (e) { log.warn('conversation', `lead changed ${id}, tag failed: ${errMsg(e)}`) }
    log.info('conversation', `lead changed ${this.currentId(id)} ${from?.account.provider ?? 'removed account'} -> ${to.account.provider} session ${providerSessionId}, previous ${previous.lastSessionId ?? '-'}`)
    try { events.emit('lead.changed', { conversationId: this.currentId(id), from: from?.account.provider ?? null, to: to.account.provider, autoSummary: false }) }
    catch (e) { log.warn('conversation', `lead changed ${id}, event failed: ${errMsg(e)}`) }
  }
  async cancel(id: string): Promise<void> {
    id = this.currentId(id)
    const state = this.runningFor(id)
    if (!state?.active || state.switching) return
    state.cancelled = true
    const session = state.session
    const startedAt = state.startedAt
    if (session) await logOp('conversation', `interrupt ${id}`, async () => {
      this.permissions.denySession(session.sessionId)
      try { await session.cancel() }
      catch (error) {
        if (state.session === session && state.startedAt === startedAt) state.cancelled = false
        throw error
      }
    })
  }
  private async withRewind<T>(id: string, name: string, run: () => Promise<T>): Promise<T> {
    return logOp('conversation', name, async () => {
      this.busy(id)
      const state = this.state(id)
      state.rewinding = true
      try {
        this.notify(id, { t: 'refresh' }, ++state.version)
        return await run()
      } finally {
        state.rewinding = false
        const current = this.currentId(id)
        this.notify(current, { t: 'refresh' }, ++state.version)
        this.drain(current)
      }
    })
  }
  /** 되돌리기에 쓸 이 대화의 Claude 리드 세션(쉬는 중이면 이어 연다) */
  private async rewindSession(id: string): Promise<Session> {
    const ref = this.refs.get(id)
    if (!ref || ref.account.provider !== 'claude') throw new Error(t('ai:rewindClaude'))
    if (!ref.sessionId) throw new Error(t('ai:rewindFirst'))
    const state = this.state(id)
    if (!state.session && !state.opening) this.warm(id)
    await state.opening
    if (!state.session) throw new Error(t('ai:openClaudeFailed'))
    await state.session.ready
    return state.session
  }
  /** 공식 rewindFiles dryRun: 이 사용자 메시지로 코드를 되돌리면 바뀔 파일. 기능이 없으면 supported=false(숨김) */
  async rewindPreview(id: string, userMessageId: string): Promise<RewindPreview> {
    return this.withRewind(id, `rewind preview ${id} ${userMessageId}`, async () => {
      const session = await this.rewindSession(id)
      if (!session.rewindFiles) { log.warn('conversation', 'rewind preview: rewindFiles unavailable, hidden'); return { supported: false } }
      try { return { supported: true, ...await session.rewindFiles(userMessageId, true) } }
      catch (e) {
        if (rewindUnsupported(e)) { log.warn('conversation', `rewind preview unsupported, hidden: ${errMsg(e)}`); return { supported: false } }
        throw e
      }
    })
  }
  /**
   * 되돌리기(VS Code 확장과 같음). code·both: 공식 rewindFiles로 파일을 되돌리고 알림을 남긴다.
   * conversation·both: 그 메시지 바로 앞까지 공식 forkSession으로 새 대화를 만들고 그 메시지 글을 돌려준다(입력창에 다시 넣는다).
   */
  async rewind(id: string, userMessageId: string, mode: RewindMode): Promise<RewindOutcome> {
    if (mode !== 'both' && mode !== 'conversation' && mode !== 'code') throw new Error(t('ai:chooseRewind'))
    return this.withRewind(id, `rewind ${mode} ${id} ${userMessageId}`, async () => {
      const ref = this.refs.get(id)
      if (!ref || ref.account.provider !== 'claude') throw new Error(t('ai:rewindClaude'))
      if (!ref.sessionId) throw new Error(t('ai:rewindFirst'))
      const prompt = this.chatMessages(id).find(m => m.role === 'user' && (m.id === userMessageId || m.sourceIds?.includes(userMessageId)))?.text ?? null
      let codeRewound = false, skippedLinks: number | undefined
      if (mode !== 'conversation') {
        const session = await this.rewindSession(id)
        if (!session.rewindFiles) { log.warn('conversation', 'rewind: rewindFiles unavailable, hidden'); return { unsupported: 'code', codeRewound, conversation: null, prompt: null } }
        let result
        try { result = await session.rewindFiles(userMessageId, false) }
        catch (e) {
          if (rewindUnsupported(e)) { log.warn('conversation', `rewind code unsupported, hidden: ${errMsg(e)}`); return { unsupported: 'code', codeRewound, conversation: null, prompt: null } }
          throw new Error(t('ai:rewindError', { error: errMsg(e) }))
        }
        if (!result.canRewind) throw new Error(result.error ? t('ai:rewindError', { error: result.error }) : t('ai:rewindFailed'))
        codeRewound = true; skippedLinks = result.skippedLinks
        this.addNotice(id, ref.account.id, codeRewindNotice(result.skippedLinks), 'rewind')
        this.notify(id, { t: 'refresh' }, ++this.state(id).version)
      }
      if (mode === 'code') return { codeRewound, conversation: null, prompt: null, ...(skippedLinks ? { skippedLinks } : {}) }
      const service = sessionService(this.db)
      if (!service.forkBefore) { log.warn('conversation', 'rewind: forkSession unavailable, hidden'); return { unsupported: 'conversation', codeRewound, conversation: null, prompt: null } }
      let forked: string | null
      try { forked = await service.forkBefore(ref.account, ref.sessionId, ref.cwd, userMessageId) }
      catch (e) {
        if (rewindUnsupported(e)) { log.warn('conversation', `rewind conversation unsupported, hidden: ${errMsg(e)}`); return { unsupported: 'conversation', codeRewound, conversation: null, prompt: null } }
        throw new Error(t('ai:chatRewindError', { prefix: codeRewound ? t('ai:codeRewound') : '', error: errMsg(e) }))
      }
      // 첫 메시지: 앞이 없으므로 새 대화에서 그 글로 다시 시작한다(VS Code 확장과 같음)
      if (!forked) return { codeRewound, conversation: null, prompt, ...(skippedLinks ? { skippedLinks } : {}) }
      const now = Date.now()
      const fork: Ref = { ...ref, id: forked, sessionId: forked, createdAt: now, updatedAt: now, needsTag: true }
      this.refs.set(fork.id, fork)
      events.emit('conversation.created', { conversationId: fork.id })
      await this.tagIfNeeded(fork.id).catch(e => log.warn('conversation', `rewind fork tag ${fork.id}: ${errMsg(e)}`))
      return { codeRewound, conversation: this.toConversation(fork), prompt, ...(skippedLinks ? { skippedLinks } : {}) }
    })
  }
  /**
   * 화면 기록을 공식 기록에서 다시 읽는다(직전 리드들은 첫 입력의 연결을 따라). 읽지 못하면 있던 기록을 두고 알린다.
   * forceSession: 그 세션은 목록의 수정 시각과 상관없이 다시 읽는다(턴이 끝난 뒤·공식 기록 변경 알림 뒤)
   */
  async refreshHistory(id: string, forceSession?: string, changed = false, previous?: PreviousLookup): Promise<void> {
    const ref = this.refs.get(id)
    if (!ref) throw new Error(t('ai:selectChatAgain'))
    if (!ref.sessionId) return
    // 같은 대화의 읽기는 하나만 돌린다. 읽는 중 들어온 변경 신호는 끝난 뒤 한 번 더 읽는다.
    const running = this.historyReads.get(ref)
    if (running) {
      // 변경 신호(턴 완료 force·목록 변경 알림)가 아니면 도는 읽기에 합친다
      if (!forceSession && !changed && running.sessionId === ref.sessionId) { log.debug('conversation', `history read ${ref.id}: joined running read`); return running.done }
      if (!running.next) {
        log.info('conversation', `history read ${ref.id}: change during read, one more read queued`)
        let resolve!: () => void
        let reject!: (error: unknown) => void
        const promise = new Promise<void>((done, failed) => { resolve = done; reject = failed })
        running.next = { promise, resolve, reject }
      }
      if (forceSession) running.next.force = forceSession
      return running.next.promise
    }
    const entry: HistoryRead = { sessionId: ref.sessionId, done: Promise.resolve() }
    const run = (force?: string, lookup?: PreviousLookup): Promise<void> => this.readHistory(ref.id, force, lookup).finally(() => {
      const next = entry.next
      if (!next) { this.historyReads.delete(ref); return }
      entry.next = undefined
      entry.sessionId = ref.sessionId
      entry.done = run(next.force)
      void entry.done.then(next.resolve, next.reject)
    })
    this.historyReads.set(ref, entry)
    entry.done = run(forceSession, previous)
    return entry.done
  }
  /** 화면 알림은 본체가 갱신한 기록을 쓰고, Claude는 화면을 열거나 포커스할 때 외부 변경도 확인한다. */
  async refreshForView(id: string, recheckHistory = true): Promise<ChatSnapshot> {
    const ref = this.refs.get(id)
    const loaded = this.histories.get(id)?.loadedFor
    const state = this.runningFor(id)
    if (!loaded && ref?.account.provider === 'codex' && state?.newCodexConversation && state.active && !state.switching) {
      log.debug('conversation', `history view ${id}: using live items during first Codex turn`)
    } else if (!ref || !loaded || loaded.sessionId !== ref.sessionId || loaded.accountId !== ref.account.id ||
      (ref.account.provider === 'claude' && recheckHistory)) await this.refreshHistory(id)
    else log.debug('conversation', `history view ${id}: using loaded history`)
    return this.snapshot(id)
  }
  /**
   * 명시 포커스 때 외부 변경 확인(Codex만). 공식 목록을 새로 읽어(동시 요청은 하나로 합침) 이 세션이 바뀌었으면
   * 기존 onListChanged가 그 세션만 다시 읽고 화면에 refresh를 보낸다.
   */
  async revalidate(id: string): Promise<void> {
    const ref = this.refs.get(id)
    if (!ref?.sessionId || ref.account.provider !== 'codex') return
    const started = Date.now()
    log.info('conversation', `revalidate ${id} start`)
    try { await sessionService(this.db).listSessions(ref.account, ref.cwd, { fresh: true }); log.info('conversation', `revalidate ${id} done ${Date.now() - started}ms`) }
    catch (e) { log.warn('conversation', `revalidate ${id} failed ${Date.now() - started}ms: ${errMsg(e)}`) }
  }
  private async readHistory(id: string, forceSession?: string, lookup?: PreviousLookup): Promise<void> {
    const ref = this.refs.get(id)
    if (!ref) throw new Error(t('ai:selectChatAgain'))
    if (!ref.sessionId) return
    const { sessionId, account } = ref
    const startedAt = Date.now()
    const state = this.runningFor(id)
    const initialTitle = forceSession === sessionId && state?.needsInitialTitle && !ref.handoffTitle
    const titleBeforeRead = ref.title
    const info = initialTitle ? await sessionService(this.db).findSession?.(account, ref.cwd, sessionId).catch(error => {
      log.warn('conversation', `initial title ${sessionId}: ${errMsg(error)}`)
      return null
    }) : undefined
    const metadata = info === undefined ? lookup : { accountId: account.id, sessionId, info }
    const result = await readChain(this.db, { ...ref }, forceSession, (account, sessionId) => readHandoffNote(this.userData, account, sessionId), metadata)
    // 읽는 동안 번호가 바뀌었으면(다음 턴이 새 세션) 그 결과는 버린다
    if (this.refs.get(id) !== ref || ref.sessionId !== sessionId || ref.account !== account) return
    if (initialTitle && info?.title && state.needsInitialTitle && ref.title === titleBeforeRead && !ref.handoffTitle) {
      state.needsInitialTitle = false
      this.updateTitle(ref, info.title)
    }
    const warning = t('ai:historyFailed')
    const previous = this.histories.get(id)
    const prevCount = previous?.messages.length ?? 0
    const perSession = new Map<string, number>()
    for (const message of result.previous) perSession.set(message.sessionId ?? '?', (perSession.get(message.sessionId ?? '?') ?? 0) + 1)
    const total = result.previous.length + result.current.length
    const diffCount = result.current.reduce((count, message) => count + (message.activity?.diffs?.length ?? 0), 0)
    const sessions = [...perSession].map(([key, count]) => `${key}=${count}`).concat(`${sessionId}(current)=${result.current.length}`).join(', ')
    log.info('conversation', `history read ${id}: ${sessions}, total ${total}, before ${prevCount}, official file changes ${diffCount}, unavailable ${!!result.unavailable}, ${Date.now() - startedAt}ms`)
    if (total === 0 && prevCount > 0) log.warn('conversation', `history read ${id}: 0 items read but ${prevCount} shown before (unavailable ${!!result.unavailable})`)
    let messages = previous?.messages ?? []
    if (!result.unavailable || result.current.length || !previous) {
      const elapsed = new Map<string, number>()
      const thinkingDuration = new Map<string, number>()
      const answered = new Map<string, NonNullable<Message['activity']>>()
      for (const item of [...messages, ...(this.runningFor(id)?.items ?? [])]) {
        if (item.sessionId && item.sessionId !== sessionId) continue
        if (item.elapsedMs !== undefined)
          for (const source of [item.id, ...(item.sourceIds ?? [])]) elapsed.set(source, item.elapsedMs)
        if (item.activity?.type === 'thinking' && item.activity.durationMs !== undefined)
          thinkingDuration.set(item.id, item.activity.durationMs)
        if (item.activity?.question?.answers || item.activity?.question?.cancelled)
          answered.set(item.id, item.activity)
      }
      messages = [...result.previous, ...result.current.map(message => ({
        ...message, sessionId, elapsedMs: message.elapsedMs ?? [message.id, ...(message.sourceIds ?? [])].map(source => elapsed.get(source)).find(value => value !== undefined),
        ...(message.activity?.question && !message.activity.question.answers && !message.activity.question.cancelled && answered.has(message.id)
          ? { activity: answered.get(message.id) } : {}),
        ...(message.activity?.type === 'thinking' && message.activity.durationMs === undefined && thinkingDuration.has(message.id)
          ? { activity: { ...message.activity, durationMs: thinkingDuration.get(message.id) } } : {})
      }))]
    }
    this.histories.set(id, { messages, loadedFor: result.unavailable ? undefined : { accountId: account.id, sessionId } })
    const notices = this.notices.get(id)
    if (notices?.some(message => message.source === 'history-read')) this.notices.set(id, notices.filter(message => message.source !== 'history-read'))
    if (result.unavailable) {
      this.addNotice(id, null, warning, 'history-read')
    }
  }
  /** 이번 턴 항목 중 공식 기록에 들어간 것(같은 ID)은 뺀다. 기록에 아직 없는 것은 남겨 사라지지 않게 한다 */
  private pruneItems(id: string): void {
    const state = this.runningFor(id)
    if (!state?.items.length) return
    const known = officialIds(this.histories.get(id)?.messages ?? [])
    const before = state.items.length
    // Retain matching IDs after a gap as ordering anchors for the next history read.
    const firstMissing = state.items.findIndex(item => !known.has(item.id) && !(item.sourceIds ?? []).some(source => known.has(source)))
    state.items = firstMissing < 0 ? [] : state.items.slice(firstMissing)
    log.info('conversation', `official history ${id}: ${before - state.items.length} live items pruned, ${state.items.length} kept for reconciliation`)
  }
  private settlePendingSends(id: string, state: Running, ids: string[]): boolean {
    const pending = state.pendingSends
    let removed = false
    for (const userId of ids) {
      if (state.firstUserEchoId === userId) state.firstUserEchoId = undefined
      const index = pending?.findIndex(send => send.userMessageId === userId) ?? -1
      if (index < 0) continue
      pending?.splice(index, 1)
      removed = true
      log.info('conversation', `pending input settled ${id} user ${userId}`)
    }
    return removed
  }
  private applyEcho(id: string, state: Running, account: Account, event: Extract<AiEvent, { t: 'user' }>, acknowledgedInputs: Set<string>, externalStream: boolean): Message[] {
    if (state.session?.sessionId) handoffInputStarted(this.userData, account, state.session.sessionId)
    const messages = echoMessages(event, account.id, account.provider, Date.now(), this.chatMessages(id))
    const inputId = event.clientId ?? event.id
    const pending = state.pendingSends
    const first = state.firstUserEchoId
    const hasUserMessage = messages.some(message => message.role === 'user')
    // Older Codex echoes may omit clientId. Only a locally started stream has an unambiguous first echo in that case.
    const firstEcho = !!first && (account.provider === 'claude' ? event.id === first : event.clientId ? event.clientId === first : !externalStream)
    const pendingId = account.provider === 'claude' ? event.id : first
    const index = pendingId ? pending?.findIndex(send => send.userMessageId === pendingId) ?? -1 : 0
    const matchesPending = account.provider === 'claude' ? index >= 0 : hasUserMessage && (!first || firstEcho)
    event.acknowledged = !acknowledgedInputs.has(inputId) && matchesPending
    if (event.acknowledged) {
      acknowledgedInputs.add(inputId)
      if (index >= 0) pending?.splice(index, 1)
    }
    if (firstEcho && hasUserMessage) state.firstUserEchoId = undefined
    if ((firstEcho || event.acknowledged) && hasUserMessage) state.firstInputConfirmed = true
    log.info('conversation', `echo ${id} user ${event.id}: ${state.pendingSends?.length ?? 0} pending left`)
    state.items = applyEchoMessages(state.items, messages)
    if (account.provider === 'claude' && event.acknowledged &&
      this.histories.get(id)?.messages.some(message => message.id === event.id || message.sourceIds?.includes(event.id))) {
      const ordered = this.chatMessages(id)
      const index = ordered.findIndex(message => message.id === messages.at(-1)?.id)
      if (index >= 0) event.beforeId = ordered[index + 1]?.id
    }
    // 카드 자리: 이 턴의 첫 사용자 메시지. 워커 결과만 넣은 턴이면 그 앞의 마지막 사용자 메시지
    if (!state.requestId) state.requestId = messages.find(m => m.role === 'user')?.id ?? (!state.unsolicitedTurn && messages.length ? this.chatMessages(id).findLast(m => m.role === 'user')?.id : undefined)
    return messages
  }
  /** 지금 턴이 답하는 사용자 메시지의 공식 ID(답하는 중이 아니면 화면의 마지막 사용자 메시지) */
  requestId(id: string): string | undefined {
    const state = this.runningFor(id)
    if (state?.active) return state.requestId
    return this.chatMessages(id).findLast(m => m.role === 'user')?.id
  }
  /** 대화 이름 = 공식 이름(Claude renameSession, Codex thread/name/set). 아직 세션 번호가 없으면 바꿀 수 없다 */
  async rename(id: string, title: string): Promise<void> {
    if (typeof title !== 'string' || !title.trim()) throw new Error(t('ai:enterName'))
    const ref = this.refs.get(id)
    if (!ref) throw new Error(t('ai:chatMissing'))
    if (!ref.sessionId) throw new Error(t('ai:renameFirst'))
    const service = sessionService(this.db)
    if (!service.rename) throw new Error(t('ai:renameUnsupported'))
    await logOp('conversation', `rename ${ref.id}`, () => service.rename!(ref.account, ref.sessionId!, ref.cwd, title.trim()))
    const state = this.runningFor(ref.id)
    if (state) state.needsInitialTitle = false
    this.updateTitle(ref, title.trim())
  }
  async setArchived(id: string, archived: boolean): Promise<Conversation> {
    return logOp('conversation', `${archived ? 'complete' : 'reopen'} ${id}`, async () => {
      const ref = this.refs.getExact(id)
      if (!ref?.sessionId) throw new Error(t('ai:completeFirst'))
      if (ref.changingArchive) throw new Error(t('ai:changingCompletion'))
      if (!!ref.archived === archived) return this.toConversation(ref)
      const service = sessionService(this.db)
      const change = archived ? service.archive : service.unarchive
      if (!change) throw new Error(t('ai:completeUnsupported'))
      const state = this.runningFor(id)
      if (archived && (state?.active || state?.work || state?.switching || state?.cli || state?.opening || state?.pendingSends?.length || state?.pendingLead || state?.unsolicitedReady || state?.unsolicitedTurn || state?.rewinding || this.orchestra.hasRunningTasks(id)))
        throw new Error(t('ai:waitTasks'))
      ref.changingArchive = true
      try {
        await change.call(service, ref.account, ref.sessionId, ref.cwd)
        ref.archived = archived
        if (archived && state) await this.closeLead(id, state, 'archive').catch(error => log.warn('conversation', `complete ${id} close: ${errMsg(error)}`))
        this.notify(id, { t: 'refresh' }, state ? ++state.version : 0)
        return this.toConversation(ref)
      } finally { ref.changingArchive = false }
    })
  }
  /**
   * 대화 지우기 = 공식 보관(Claude archiveSession, Codex thread/archive: 기록은 지우지 않고 목록에서만 빠짐).
   * 보관하면 한울 쪽 상태(진행 중 작업·화면 상태)도 정리한다. 작업·워커 세션 줄과 첨부 파일은 남긴다(보관한 기록이 가리키므로, 워커 기록 정리는 설정의 정리 기능).
   * 공식 보관이 없으면 한울 쪽 상태만 정리하고 그 사실을 오류 문구로 알린다(목록에는 남는다).
   * 반환: 목록에서 빠졌는지
   */
  async delete(id: string): Promise<boolean> {
    const ref = this.refs.get(id)
    if (!ref) return false
    await this.forget(id)
    let archived = !ref.sessionId
    let unsupported = false
    if (ref.sessionId) {
      const service = sessionService(this.db)
      if (!service.archive) unsupported = true
      else {
        try { await service.archive(ref.account, ref.sessionId, ref.cwd); archived = true }
        catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'UNSUPPORTED_METHOD') unsupported = true
          else throw new Error(t('ai:archiveFailed', { error: errMsg(e) }))
        }
      }
    }
    if (archived) { this.refs.delete(id); replaceLastConversation(this.db, ref.id, null) }
    if (unsupported) {
      log.warn('conversation', `delete ${ref.id}: official archive unavailable, cleared Han-ul state only`)
      throw new Error(t('ai:archiveUnsupported'))
    }
    return true
  }
  /** 한울 쪽 상태만 정리한다(진행 중 턴·워커 멈춤, 화면 상태). 공식 기록은 건드리지 않는다 */
  private async forget(id: string): Promise<void> {
    await logOp('conversation', `forget ${id}`, async () => {
      this.deleting.add(id)
      try {
        const state = this.runningFor(id)
        this.pending.delete(id)
        if (state) {
          state.pendingLead = undefined
          state.cancelled = true
          await state.opening
          if (state.session) this.permissions.denySession(state.session.sessionId)
          await state.session?.close('delete conversation')
          await state.work
        }
        const tasks = this.orchestra.status(id)
        await this.orchestra.deleteConversation(id)
        for (const task of tasks) this.taskFiles.delete(task.id)
        this.pending.delete(id)
        this.histories.delete(id)
        this.notices.delete(id)
        this.running.delete(this.refs.get(id)!)
      } finally {
        // 지우다 실패해도 이 대화가 계속 "닫는 중"으로 남지 않게 한다
        this.deleting.delete(id)
      }
    })
  }
  async close(): Promise<void> {
    this.stopping = true
    this.permissions.denyAll('app quit')
    this.orchestra.beginShutdown()
    await endChildren()
    await this.stopPrestart()
    for (const state of this.running.values()) { state.cancelled = true; await state.opening; await state.session?.close('app quit') }
    await Promise.all(this.checks.values())
    await Promise.all([...this.running.values()].map(state => state.work))
    await this.orchestra.close()
    log.info('conversation', 'sessions closed')
  }
  /** 계정 연결 끊기·지우기 전: 그 계정의 총괄 세션(답변 중이면 멈춤)과 워커를 닫는다 */
  async closeAccount(accountId: string): Promise<void> {
    await logOp('conversation', `close account ${accountId}`, async () => {
      for (const draft of this.drafts.values()) if (draft.account.id === accountId) await this.stopPrestart(draft.draftId)
      // 이 계정으로 들어오는 전환은 취소하고, 다른 계정으로 나가는 전환은 이 계정을 다 쓸 때까지 기다린 뒤 정리한다
      const switches = [...this.runningEntries()].flatMap(([id, state]) => {
        const { leadSwitch } = state
        if (leadSwitch?.from !== accountId && leadSwitch?.to !== accountId) return []
        // 이미 이 계정의 리드가 된 대화는 아래에서 답변과 함께 멈춘다
        if (leadSwitch.to === accountId) {
          if (this.refs.get(id)?.account.id === accountId) return []
          state.cancelled = true
        }
        log.info('conversation', `close account ${accountId}: ${leadSwitch.to === accountId ? 'cancel incoming' : 'wait for outgoing'} lead switch ${id}`)
        return [leadSwitch.settled]
      })
      await Promise.all(switches)
      const ids = [...this.refs.entries()].filter(([, ref]) => ref.account.id === accountId).map(([id]) => id)
      for (const id of ids) {
        const state = this.runningFor(id)
        if (!state) continue
        if (state.active) { state.cancelled = true; if (state.session) await state.session.cancel().catch(() => undefined) }
        await this.closeLead(id, state, 'close account')
      }
      await this.orchestra.closeAccount(accountId)
    })
  }
  async closeForCleanup(): Promise<void> {
    if ([...this.running.values()].some(state => state.active || state.switching)) throw new Error(t('ai:waitCleanup'))
    await this.orchestra.closeForCleanup()
    await this.stopPrestart()
    for (const [id, state] of this.runningEntries()) await this.closeLead(id, state, 'cleanup')
  }
}

/** Values ('default' first) plus the CLI's per-model details when there are any. */
function modelList(models: string[], info?: ModelInfo[]): ModelList {
  const list = normalizeModels(models)
  log.info('conversation', `model list: ${list.length} values, ${info?.length ?? 0} with details`)
  return info?.length ? { models: list, info } : { models: list }
}

/** 공식 기록 메시지가 담은 AI의 ID 전부 */
function officialIds(messages: Message[]): Set<string> {
  const ids = new Set<string>()
  for (const message of messages) { ids.add(message.id); for (const source of message.sourceIds ?? []) ids.add(source) }
  return ids
}
