import { t } from '../../shared/i18n'
import { syncSessionPermission } from '../accounts/permissions'
import { codexExecControl } from '../adapters/codexExec'
import { claudeTaskActivity, onClaudeBackgroundChanged } from '../adapters/claude'
import { TurnTiming, turnTiming } from '../adapters/timing'
import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import type { Account, Adapter, McpServerConfig, PermissionRequest, Provider, Session, Usage } from '../adapters/types'
import type { TeamLimitChoice, TeamLimitPhase } from '../../shared/leadUsage'
import { usageKnown } from '../../shared/usageWindows'
import { withCodexAgentStates } from '../adapters/types'
import type { Accounts } from '../accounts'
import { isDefaultHome } from '../accounts/loginInfo'
import { Bridge } from '../bridge'
import { DISCOVERY_FILE } from '../bridge/connector'
import { WORKER_INSTRUCTIONS, keepTeamInstruction, modeSwitchNote, writeInstructions } from '../conversation/instructions'
import { events } from '../events'
import { log, logOp } from '../log'
import type { PermissionQueue } from '../permission'
import { isInside, realAbsolute } from '../projects/paths'
import type { DB } from '../store/db'
import { FileChanges } from '../results/changes'
import { combineWorkActivity, type ChatEvent, type ResultFile, type WorkActivity, type WorkerHistory, type WorkerTabAction, type WorkerViewState } from '../../shared/ipc-types'
import { atTeammateStop, chooseWorker, decideTeam, delegationNote, headroom, teamMode, type Candidate, type TeamAccount, type TeamMode, type TeamSelection } from './choice'
import { readSetting, saveSetting } from '../store/settings'
import { readWorkerRules } from './workerRules'
import { launchRules } from '../rules'
import { readSession, sessionService } from '../transcript/sessions'
import { attachmentBlock, prepareAttachments } from '../attachments'
import { attachmentsFrom } from '../transcript'
import type { Attachment } from '../../shared/ipc-types'
import { rekeyWorkerTabs, workerTabs } from '../store/workerTabs'

export type Task = { id: string; conversation_id: string; worker_account_id: string | null; session_id: string | null; title: string; files: string; status: 'running' | 'question' | 'done' | 'error' | 'cancelled' | 'stopped'; started_at: number; ended_at: number | null }
export type TaskInput = { title: string; prompt: string; files: string[]; readOnly?: boolean; worker?: string; model?: string; effort?: string }
type ConfirmedTeamUsage = { accountId: string; usage: Usage | null; keepVersion?: number }
type AnnouncedMode = { onAdopt?: (id: string) => void; solo: boolean; keep: boolean; phase?: TeamLimitPhase; teammateId?: string; unknown?: boolean }
type Worker = { requestId?: string; task: Task; account?: Account; session?: Session; endpoint?: McpServerConfig; rowId: string; providerId?: string; model?: string; effort?: string; busy: boolean; cancelled: boolean; execTurn?: ReturnType<typeof codexExecControl>; stopping?: Promise<void>; stopError?: string; prompt?: string; question?: string; timer?: ReturnType<typeof setTimeout>; work?: Promise<void>; closing?: Promise<void> }
const unfinished = (status: Task['status']) => status === 'running' || status === 'question'
export type TaskMessage = { task: Task; accountId: string | null; kind: 'task_result' | 'task_question'; text: string; files?: ResultFile[]; undeclaredFiles?: string[] }

export const normalizePrompt = (prompt: string): string => prompt.normalize('NFC').trim().replace(/\s+/g, ' ')
const DISPATCH_KEYS = new Set<string>(['title', 'prompt', 'files', 'readOnly', 'worker', 'model', 'effort'])

export class Orchestra {
  readonly bridge = new Bridge()
  scheduleTools?: {
    start(conversationId: string, id: string, date: string): unknown
    setNotifications(id: string, enabled: boolean): boolean
    add(input: unknown): unknown; list(offset?: number): unknown
    search(query?: string, offset?: number): unknown; change(id: string, date: string, input: unknown): unknown
    drop(id: string, date?: string): unknown; mark(id: string, date: string, state: import('../schedule/repository').OccurrenceState | 'pending'): unknown
  }
  addonTools?: Record<string, (conversationId: string, args: any) => unknown>
  switchLead: (id: string, provider: Provider, model?: string, accountId?: string) => unknown = () => { throw new Error(t('ai:switchUnavailable')) }
  requestId: (id: string) => string | undefined = () => undefined
  workerImages: (id: string, prompt: string) => Attachment[] = () => []
  openResult?: (id: string, name: 'open_url' | 'open_preview', input: unknown, external: boolean, projectId?: string | null) => Promise<unknown>
  useBrowser?: (id: string, name: 'view_browser' | 'use_browser', args: Record<string, unknown>, projectId?: string | null) => Promise<unknown>
  onProgress: (event: ChatEvent) => void = () => undefined
  private workers = new Map<string, Worker>()
  private waitingPermissions = new Map<string, number>()
  private stopped = false
  private endpoints = new Map<string, McpServerConfig>()
  /** 작업별 마지막 결과·질문(기다려서 받기·상태 조회가 같은 내용을 돌려준다) */
  private results = new Map<string, TaskMessage>()
  private waiters = new Map<string, Set<() => void>>()
  /** 리드가 도구로 받은 결과를 자동 전달에서 뺀다. */
  delivered: (conversationId: string, message: TaskMessage) => void = () => undefined
  onDispatch: (conversationId: string, taskTitle: string, taskId: string) => void = () => undefined
  onUsageSolo: (conversationId: string, teammateStopPercent: number) => void = () => undefined
  onTeamModeChanged: (conversationId: string, mode: TeamMode) => void = () => undefined
  constructor(private db: DB, private userData: string, private adapters: Record<Provider, Adapter>, private accounts: Accounts,
    private permissions: PermissionQueue, private result: (message: TaskMessage) => void, private notice: (id: string, text: string) => void,
    private openUrl: (url: string) => Promise<void>) {
    // 리드 도구 연결 키는 저장해 두고 실행마다 같은 키를 쓴다(Codex 데몬에 남아 있는 스레드가 앱을 다시 켠 뒤에도 같은 설정으로 부른다)
    this.bridge.configure({ discoveryFile: path.join(userData, DISCOVERY_FILE), lookup: key => {
      const row = db.prepare('SELECT conversation_id FROM mcp_endpoints WHERE key=?').get(key) as { conversation_id: string } | undefined
      if (!row) return undefined
      const conversation = () => this.endpointConversation(key) ?? row.conversation_id
      return { role: 'lead', call: (name, args) => this.call(conversation(), name, args) }
    } })
    const interrupted = db.prepare("SELECT DISTINCT conversation_id FROM tasks WHERE status IN ('running','question','queued')").all() as { conversation_id: string }[]
    db.prepare("UPDATE tasks SET status='stopped', ended_at=? WHERE status IN ('running','question','queued')").run(Date.now())
    this.interrupted = interrupted.map(row => row.conversation_id)
  }
  /** 생성 중엔 알리지 않는다(받는 쪽이 아직 만들어지는 중일 수 있다). 앱 준비가 끝난 뒤 한 번 부른다. */
  private interrupted: string[] = []
  start(): void {
    const ids = this.interrupted
    this.interrupted = []
    if (ids.length) log.info('orchestra', `interrupted tasks notice: ${ids.length} conversation(s)`)
    for (const id of ids) this.notice(id, t('ai:tasksStopped'))
  }
  /** 열린 대화의 폴더·리드 계정·프로젝트(Conversations가 알려 준다). 대화 번호 = 리드 세션 id */
  lookup: (id: string) => { cwd: string; leadId: string; projectId: string; sessionId?: string | null } | undefined = () => undefined
  private context(id: string) {
    id = this.resolve(id)
    const open = this.lookup(id)
    if (open) return open
    // 열려 있지 않은 대화(앱을 다시 켠 뒤 결과 읽기 등): 그 대화 작업에 남긴 프로젝트·리드 계정
    const row = this.db.prepare('SELECT p.path AS cwd, t.lead_account_id AS leadId, t.project_id AS projectId FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.conversation_id=? LIMIT 1').get(id) as { cwd: string; leadId: string; projectId: string } | undefined
    if (!row) throw new Error(t('ai:chatMissing'))
    return row
  }
  /**
   * 대화 번호(리드 세션 id)가 바뀜: 작업·워커 세션 줄과 실행 중 워커·리드 도구 연결을 새 번호로 옮긴다.
   * 리드 도구 연결은 옛 번호로 계속 불릴 수 있어 resolve로 새 번호를 따라간다.
   */
  resolve: (id: string) => string = id => id
  rekey(from: string, to: string): void {
    if (!from || !to || from === to) return
    const moved = this.db.transaction(() => {
      rekeyWorkerTabs(this.db, from, to)
      const selection = this.selection(from, false)
      if (selection) this.saveSelection(to, selection)
      this.saveSelection(from, undefined)
      return {
        tasks: this.db.prepare('UPDATE tasks SET conversation_id=? WHERE conversation_id=?').run(to, from).changes,
        sessions: this.db.prepare('UPDATE sessions SET conversation_id=? WHERE conversation_id=?').run(to, from).changes,
        endpoints: this.db.prepare('UPDATE mcp_endpoints SET conversation_id=? WHERE conversation_id=?').run(to, from).changes
      }
    })()
    for (const worker of this.workers.values()) if (worker.task.conversation_id === from) worker.task.conversation_id = to
    const endpoint = this.endpoints.get(from)
    if (endpoint && !this.endpoints.has(to)) { this.endpoints.set(to, endpoint); this.endpoints.delete(from) }
    if (this.keepVersions.has(from)) { this.keepVersions.set(to, this.keepVersions.get(from)!); this.keepVersions.delete(from) }
    if (this.modes.has(from) && !this.modes.has(to)) { this.modes.set(to, this.modes.get(from)!); this.modes.delete(from) }
    if (this.announced.has(from) && !this.announced.has(to)) { this.announced.set(to, this.announced.get(from)!); this.announced.delete(from) }
    log.info('orchestra', `rekey ${from} -> ${to}: ${moved.tasks} tasks, ${moved.sessions} worker sessions`)
  }
  private modes = new Map<string, TeamMode>()
  private keepVersions = new Map<string, number>()
  private nextKeepVersion = 0
  private keepReadVersion(id: string): number {
    return this.keepVersions.get(this.resolve(id)) ?? 0
  }
  phase(id: string): TeamLimitPhase | undefined {
    const mode = this.modes.get(this.resolve(id))
    if (mode) return mode.phase
    const selection = this.selection(id)
    return selection?.stopped.length ? selection.kind : undefined
  }
  /** 리드 세션이 알고 있는 모드(시작 지시문 또는 마지막 전환 안내) */
  private announced = new Map<string, AnnouncedMode>()
  private modeKey(leadId: string, sessionId: string): string {
    return `orchestra.announced.${JSON.stringify([leadId, sessionId])}`
  }
  private savedMode(leadId: string, sessionId: string): AnnouncedMode | undefined {
    const saved = readSetting(this.db, this.modeKey(leadId, sessionId))
    return saved ? JSON.parse(saved) : undefined
  }
  private saveMode(leadId: string, sessionId: string, { solo, keep, phase, teammateId }: AnnouncedMode): void {
    saveSetting(this.db, this.modeKey(leadId, sessionId), JSON.stringify({ solo, keep, phase, teammateId }))
    log.info('orchestra', `lead instructions ${sessionId} lead=${leadId} solo=${solo} keep=${keep}`)
  }
  /** 새 지시가 적용된 세션은 공식 번호를 받은 뒤 기록한다. */
  saveLaunchMode(id: string, leadId: string, sessionId: string): void {
    const mode = this.announced.get(id)
    if (mode && sessionId) this.saveMode(leadId, sessionId, mode)
  }
  private announce(id: string, leadId: string, mode: AnnouncedMode): void {
    id = this.resolve(id)
    this.announced.set(id, mode)
    this.saveMode(leadId, this.lookup(id)?.sessionId ?? id, mode)
  }
  /** CLI 화면(Claude)의 UserPromptSubmit 훅 추가 문맥: 채팅의 다음 메시지 알림과 같은 내용. 훅 제한(5초) 안에 못 끝내면 다음 입력에 다시 */
  async cliNote(id: string, timeoutMs = 3500): Promise<string | undefined> {
    id = this.resolve(id)
    const { leadId } = this.context(id)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<undefined>(ok => { timer = setTimeout(() => ok(undefined), timeoutMs) })
    const keepVersion = this.keepReadVersion(id)
    let accounts: TeamAccount[] | undefined
    try {
      accounts = await Promise.race([this.teamAccounts(leadId, { fresh: !!this.selection(id) }).catch(() => undefined), late])
    } finally { clearTimeout(timer) }
    if (!accounts) { log.warn('orchestra', `cli note ${id}: team mode not ready in ${timeoutMs}ms, retry next prompt`); return undefined }
    return this.noteForTeam(this.resolve(id), leadId, accounts, keepVersion)
  }
  private keepKey(id: string) { return `orchestra.keep.${id}` }
  private selection(id: string, resolve = true): TeamSelection | undefined {
    if (resolve) id = this.resolve(id)
    const saved = readSetting(this.db, this.keepKey(id))
    if (!saved) return undefined
    if (saved !== '1') return JSON.parse(saved)
    const used = readSetting(this.db, `orchestra.keepUsed.${id}`)
    return { kind: 'continue', stopped: used && used !== '1' ? JSON.parse(used) : [] }
  }
  private saveSelection(id: string, selection: TeamSelection | undefined): void {
    if (selection) saveSetting(this.db, this.keepKey(id), JSON.stringify(selection))
    else this.db.prepare('DELETE FROM settings WHERE key=?').run(this.keepKey(id))
    this.db.prepare('DELETE FROM settings WHERE key=?').run(`orchestra.keepUsed.${id}`)
  }
  keepsTeam(id: string): boolean { return this.selection(id)?.kind === 'continue' }
  /** 팀원 후보 상태: 로그인·제외·사용량(못 읽으면 null). 제외·로그아웃 계정은 사용량을 읽지 않는다 */
  private async teamAccounts(leadId?: string, { fresh = false, confirmed }: { fresh?: boolean; confirmed?: ConfirmedTeamUsage } = {}): Promise<TeamAccount[]> {
    const rows = await this.accounts.list()
    const accounts = await Promise.all(rows.map(async row => ({ account: row.account, login: row.login,
      usage: row.login === 'ok' && (!row.account.teamExcluded || row.account.id === leadId)
        ? confirmed?.accountId === row.account.id ? confirmed.usage : await this.accounts.usage(row.account.id, { fresh }).catch(() => null) : null })))
    const excluded = this.accounts.teamExcludedIds()
    return accounts.map(row => ({ ...row, account: { ...row.account, teamExcluded: excluded.has(row.account.id) } }))
  }
  /** 이 대화의 단독/오케스트라 판단. 바뀌면 로그(이유 포함) */
  async teamMode(id: string, leadId?: string, confirmed?: ConfirmedTeamUsage, forAI = false): Promise<TeamMode> {
    id = this.resolve(id)
    const lead = leadId ?? this.context(id).leadId
    const keepVersion = confirmed?.keepVersion ?? this.keepReadVersion(id)
    const fresh = !!this.selection(id)
    const accounts = await this.teamAccounts(lead, { fresh, confirmed })
    return this.updateTeamMode(id, leadId ?? this.lookup(this.resolve(id))?.leadId ?? lead, accounts, { preview: id.startsWith('draft:'), keepVersion, fresh, forAI, useCached: true })
  }
  /** 팀 화면의 늦은 사용량 조회도 완료한 원본 값을 재사용해 메인에서 모드를 갱신한다. */
  async usageForTeam(id: string, accountId: string): Promise<Usage | null> {
    const keepVersion = this.keepReadVersion(id)
    const usage = await this.accounts.usage(accountId, { fresh: true })
    void this.teamMode(id, undefined, { accountId, usage, keepVersion }).catch(e => log.warn('orchestra', `usage team mode ${id}: ${String(e)}`))
    return usage
  }
  private updateTeamMode(id: string, lead: string, accounts: TeamAccount[], { preview = false, keepVersion, fresh = false, forAI = false, useCached = false, choice }: {
    preview?: boolean; keepVersion?: number; fresh?: boolean; forAI?: boolean; useCached?: boolean; choice?: TeamSelection
  } = {}): TeamMode {
    if (!preview) id = this.resolve(id)
    const { teammateStopPercent: threshold } = readWorkerRules(this.userData)
    const previous = this.selection(id)
    const before = this.modes.get(id)
    const stale = keepVersion !== undefined && keepVersion !== this.keepReadVersion(id)
    if (stale && before) return before
    // 실패한 조회와 늦게 도착한 값은 복귀 판단에 쓰지 않는다.
    accounts = accounts.map(row => {
      const known = this.accounts.knownUsage(row.account.id)
      return known && row.usage && known.checkedAt > row.usage.checkedAt ? { ...row, usage: known } : row
    })
    if (useCached && !previous && !choice) {
      accounts = accounts.map(row => row.usage || row.login !== 'ok' || row.account.teamExcluded
        ? row : { ...row, usage: this.accounts.knownUsage(row.account.id) })
    }
    const { selection, phase, returned } = decideTeam(accounts, lead, choice ?? previous, threshold, fresh && !stale && !preview)
    const keep = selection?.kind === 'continue'
    const mode = teamMode(accounts, lead, keep, threshold, 'screen', phase)
    if (selection?.kind === 'teammateOnly') mode.teammateId = selection.accountId
    if (preview || stale) return mode

    if (JSON.stringify(previous) !== JSON.stringify(selection)) {
      this.saveSelection(id, selection)
      this.keepVersions.set(id, ++this.nextKeepVersion)
    }
    const sessionId = this.lookup(id)?.sessionId
    const last = before ?? (sessionId ? this.savedMode(lead, sessionId) : undefined)
    this.modes.set(id, mode)
    const changed = last?.phase !== phase || last?.solo !== mode.solo || last?.keep !== keep
    if (changed || returned.length) {
      log.info('orchestra', `team mode ${id} lead=${lead} phase=${phase ?? (mode.solo ? 'solo' : 'team')} keep=${keep} stopped=${selection?.stopped.join(',') ?? ''} returned=${returned.map(row => row.account.id).join(',')} threshold=${threshold}%`)
    }
    if (phase === 'waiting' && previous?.kind !== 'waiting') {
      this.notice(id, t('ai:teamLimitWarning', { percent: threshold }))
      this.onUsageSolo(id, threshold)
    } else if (choice?.kind === 'leadOnly') {
      this.notice(id, t('ai:teamLimitLeadOnly'))
    } else if (choice?.kind === 'teammateOnly') {
      this.notice(id, t('ai:teamLimitTeammateOnly', { name: this.accounts.get(choice.accountId).name }))
    } else if (phase === 'continue' && (choice?.kind === 'continue' || !previous?.stopped.length || last?.phase === 'partial')) {
      this.notice(id, t('ai:teamLimitContinued'))
    } else if (returned.length && selection?.stopped.length) {
      this.notice(id, t('ai:teamLimitPartial', { names: returned.map(row => row.account.name).join(', ') }))
    } else if (previous?.kind === 'teammateOnly' && !returned.length && !phase) {
      this.notice(id, t('ai:teamLimitTeammateEnded'))
    } else if (previous?.stopped.length && !selection && (previous.kind === 'leadOnly' || previous.kind === 'teammateOnly')) {
      this.notice(id, t('ai:teamLimitSingleEnded'))
    } else if (previous?.stopped.length && !selection && !mode.solo) {
      this.notice(id, t('ai:teamLimitRestored'))
    } else if (last && last.solo !== mode.solo && !phase) {
      this.notice(id, mode.solo ? t('ai:soloSwitch', { reasons: mode.reasons.join(', '), tip: '' }) : t('ai:teamRestored'))
    }
    this.onTeamModeChanged(id, mode)
    if (!forAI) return mode
    const aiMode = teamMode(accounts, lead, keep, threshold, 'ai', phase)
    if (mode.teammateId) aiMode.teammateId = mode.teammateId
    return aiMode
  }
  /** 복귀 시 화면은 직전 모드와 비교하고, Claude는 이전 지시를 유지한다. */
  async launchMode(id: string, leadId: string, separate = false, resume?: { provider: Provider; sessionId: string }): Promise<boolean> {
    return (await this.launchTeam(id, leadId, separate, resume)).solo
  }
  async launchTeam(id: string, leadId: string, separate = false, resume?: { provider: Provider; sessionId: string }, prestart = false): Promise<TeamMode> {
    // 계정 목록을 못 읽으면 사용량을 못 읽은 것과 같이 '모름'으로 보고 단독으로 시작한다.
    const keepVersion = this.keepReadVersion(id)
    const fresh = !separate && !!this.selection(id)
    const accounts = await this.teamAccounts(leadId, { fresh }).catch(e => {
      log.warn('orchestra', `lead startup team mode ${id}: account list unavailable (${e instanceof Error ? e.message : String(e)}), treated as unknown`)
      return [] as TeamAccount[]
    })
    if (!separate) id = this.resolve(id)
    const previous = resume && this.savedMode(leadId, resume.sessionId)
    const mode = this.updateTeamMode(id, leadId, accounts, { preview: separate || prestart, keepVersion, fresh })
    const current = { solo: mode.solo, keep: mode.keep, phase: mode.phase, teammateId: mode.teammateId }
    if (resume?.provider === 'claude') {
      // 팀원이 없는 기존 단독 대화는 별도 안내가 필요 없다.
      const hasTeammate = accounts.some(row => row.account.id !== leadId && (row.login === 'ok' || !isDefaultHome(row.account)))
      this.announced.set(id, previous ?? (hasTeammate ? { ...current, unknown: true } : current))
      if (!previous && !hasTeammate) this.saveMode(leadId, resume.sessionId, current)
    } else {
      // 인계 또는 준비 대화 채택 후에만 새 리드의 시작 지시와 같은 조회 결과를 대화에 반영한다.
      this.announced.set(id, separate || prestart ? {
        ...current, onAdopt: next => this.updateTeamMode(next, leadId, accounts, { keepVersion })
      } : current)
    }
    return mode
  }
  /** 사용자가 말로 요청한 팀원 제외(팀원 창 스위치와 같은 값). 잘못된 계정이 있으면 하나도 바꾸지 않는다 */
  private async setTeamExcluded(id: string, accountIds: unknown, excluded: unknown) {
    if (!Array.isArray(accountIds) || !accountIds.length || typeof excluded !== 'boolean') throw new Error('Check account IDs and excluded.')
    for (const accountId of accountIds) this.accounts.get(accountId)
    for (const accountId of accountIds) this.accounts.setTeamExcluded(accountId, excluded)
    const { solo, reasons } = await this.teamMode(id, undefined, undefined, true)
    return { solo, reasons, excludedAccountIds: [...this.accounts.teamExcludedIds()] }
  }
  async setKeepTeam(id: string, keep: boolean, forAI = false): Promise<TeamMode> {
    if (typeof keep !== 'boolean') throw new Error('Check the keep-team setting.')
    id = this.resolve(id)
    return logOp('orchestra', `keep team ${id}=${keep}`, async () => {
      const { leadId } = this.context(id)
      const changed = this.keepsTeam(id) !== keep
      if (changed) {
        this.keepVersions.set(id, ++this.nextKeepVersion)
        this.saveSelection(id, keep ? { kind: 'continue', stopped: [] } : undefined)
      }
      const keepVersion = this.keepReadVersion(id)
      const accounts = await this.teamAccounts(leadId, { fresh: true })
      id = this.resolve(id)
      const mode = this.updateTeamMode(id, this.context(id).leadId, accounts, { keepVersion, fresh: true, forAI })
      if (changed && mode.keep === keep && !mode.phase) {
        this.notice(id, t('ai:keepChanged', {
          label: t('ai:keepTeam', { percent: mode.teammateStopPercent }), state: keep ? t('ai:keepOn') : t('ai:keepOff')
        }))
      }
      return mode
    })
  }
  async chooseLimit(id: string, choice: TeamLimitChoice): Promise<TeamMode> {
    id = this.resolve(id)
    return logOp('orchestra', `team choice ${id} ${choice.kind}`, async () => {
      const { leadId } = this.context(id)
      const keepVersion = this.keepReadVersion(id)
      const accounts = await this.teamAccounts(leadId, { fresh: true })
      id = this.resolve(id)
      if (keepVersion !== this.keepReadVersion(id) || this.context(id).leadId !== leadId) throw new Error(t('ai:stateChanged'))
      const mode = this.updateTeamMode(id, leadId, accounts, { keepVersion, fresh: true })
      if (!mode.limit) throw new Error(t('ai:stateChanged'))
      if (choice.kind === 'continue') {
        if (!mode.limit.canContinue) throw new Error(t('ai:stateChanged'))
        return this.updateTeamMode(id, leadId, accounts, { choice: { kind: 'continue', stopped: [] } })
      }
      const eligible = mode.limit.accounts.some(row => choice.kind === 'leadOnly' ? row.lead
        : choice.kind === 'teammateOnly' && !row.lead && row.id === choice.accountId)
      if (!eligible) throw new Error(t('ai:stateChanged'))
      const stopped = accounts.filter(row => row.account.id !== leadId && !row.account.teamExcluded &&
        row.login === 'ok' && row.usage && atTeammateStop(row.usage, mode.teammateStopPercent)).map(row => row.account.id)
      return this.updateTeamMode(id, leadId, accounts, { choice: { ...choice, stopped } })
    })
  }
  private async keepTeam(id: string): Promise<string> {
    const mode = await this.setKeepTeam(id, true, true)
    this.announce(id, this.context(id).leadId, { solo: mode.solo, keep: mode.keep, phase: mode.phase, teammateId: mode.teammateId })
    return modeSwitchNote(this.userData, mode.solo, mode.keep, false, mode.phase, mode.teammateId)
  }
  /** 새 배정에만 적용한다. 진행 중인 작업은 기존 계정으로 이어 간다. */
  private assignable(mode: TeamMode, candidates: Candidate[], leadId: string): Candidate[] {
    const excluded = this.accounts.teamExcludedIds()
    if (mode.solo || mode.phase === 'waiting') return []
    if (mode.teammateId) return candidates.filter(c => c.account.id === mode.teammateId && !excluded.has(c.account.id) && !this.stoppingAccount(c.account.id))
    return candidates.filter(c => !this.stoppingAccount(c.account.id) &&
      (c.account.id === leadId || (!excluded.has(c.account.id) && (mode.phase === 'continue' || !atTeammateStop(c.usage, mode.teammateStopPercent)))))
  }
  private stoppingAccount(accountId: string): boolean {
    return [...this.workers.values()].some(w => w.task.status === 'running' && (w.stopping || w.stopError) && w.account?.id === accountId)
  }
  async candidates(leadId?: string, fresh = false): Promise<Candidate[]> {
    return this.candidatesWithUsage(await this.teamAccounts(leadId, { fresh }))
  }
  private candidatesWithUsage(accounts: TeamAccount[]): Candidate[] {
    return accounts.flatMap(({ account, usage }) => usageKnown(usage) ? [{ account, usage }] : [])
  }
  async leadNote(id: string, onDelivery?: (confirm: () => void) => void): Promise<string | undefined> {
    id = this.resolve(id)
    const { leadId } = this.context(id)
    const keepVersion = this.keepReadVersion(id)
    const accounts = await this.teamAccounts(leadId, { fresh: !!this.selection(id) }).catch(e => { log.warn('orchestra', `team mode ${id}: ${String(e)}`); return undefined })
    if (accounts) return this.noteForTeam(this.resolve(id), leadId, accounts, keepVersion, onDelivery)
  }
  private noteForTeam(id: string, leadId: string, accounts: TeamAccount[], keepVersion?: number, onDelivery?: (confirm: () => void) => void): string | undefined {
    const mode = this.updateTeamMode(id, leadId, accounts, { keepVersion, fresh: !!this.selection(id) })
    let switched: string | undefined
    const announced: AnnouncedMode = this.announced.get(id) ?? { solo: false, keep: false }
    if (announced.unknown || announced.solo !== mode.solo || announced.keep !== mode.keep || announced.phase !== mode.phase || announced.teammateId !== mode.teammateId) {
      switched = modeSwitchNote(this.userData, mode.solo, mode.keep, !announced.unknown && (announced.solo !== mode.solo || !!announced.phase), mode.phase, mode.teammateId)
      const confirm = () => this.announce(id, leadId, { solo: mode.solo, keep: mode.keep, phase: mode.phase, teammateId: mode.teammateId })
      if (onDelivery) onDelivery(confirm)
      else confirm()
    }
    const known = this.accounts.cachedUsage()
    if (known.length && known.every(candidate => headroom(candidate.usage) < 0)) this.notice(id, t('ai:nearLimit'))
    if (mode.solo || mode.phase === 'waiting') return switched
    const { weeklyWarnPercent } = readWorkerRules(this.userData)
    const candidates = this.assignable(mode, this.candidatesWithUsage(accounts), leadId)
    return [switched, delegationNote(candidates, weeklyWarnPercent)].filter(Boolean).join('\n') || undefined
  }
  private endpointConversation(key: string): string | undefined {
    return (this.db.prepare('SELECT conversation_id FROM mcp_endpoints WHERE key=?').get(key) as { conversation_id: string } | undefined)?.conversation_id
  }
  async leadServer(id: string, separate = false): Promise<McpServerConfig> {
    if (!separate) id = this.resolve(id)
    const existing = this.endpoints.get(id)
    if (existing) return existing
    const saved = this.db.prepare('SELECT key FROM mcp_endpoints WHERE conversation_id=? LIMIT 1').get(id) as { key: string } | undefined
    const key = saved?.key ?? randomUUID()
    if (!saved) this.db.prepare('INSERT INTO mcp_endpoints(key, conversation_id, created_at) VALUES(?,?,?)').run(key, id, Date.now())
    const conversation = () => this.endpointConversation(key) ?? id
    const endpoint = await this.bridge.endpoint('lead', (name, args) => this.call(conversation(), name, args), key)
    this.endpoints.set(id, endpoint)
    log.info('orchestra', `lead server ${this.resolve(id)} key=${key} ${saved ? 'reused' : 'new'}`)
    return endpoint
  }
  closeLeadServer(id: string): void {
    const endpoint = this.endpoints.get(id)
    if (endpoint) this.bridge.revoke(endpoint)
    this.endpoints.delete(id)
    this.modes.delete(id)
    this.announced.delete(id)
    this.db.prepare('DELETE FROM mcp_endpoints WHERE conversation_id=?').run(id)
  }
  adoptLeadServer(from: string, to: string): (() => void) | undefined {
    this.db.prepare('UPDATE mcp_endpoints SET conversation_id=? WHERE conversation_id=?').run(to, from)
    if (this.modes.has(from)) { this.modes.set(to, this.modes.get(from)!); this.modes.delete(from) }
    const announced = this.announced.get(from)
    if (announced) {
      this.announced.delete(from)
      this.announced.set(to, announced)
    }
    const endpoint = this.endpoints.get(from)
    if (endpoint) {
      const old = this.endpoints.get(to)
      if (old && old !== endpoint) this.bridge.revoke(old)
      this.endpoints.delete(from)
      this.endpoints.set(to, endpoint)
    }
    return this.takeLaunchMode(to)
  }
  takeLaunchMode(to: string): (() => void) | undefined {
    const announced = this.announced.get(to)
    const apply = announced?.onAdopt
    if (announced && apply) {
      delete announced.onAdopt
      return () => apply(to)
    }
  }
  async call(id: string, name: string, args: any, workerProjectId?: string | null): Promise<unknown> {
    id = this.resolve(id)
    if (this.stopped) throw new Error(t('ai:shuttingDown'))
    if (this.scheduleTools) {
      if (name === 'set_schedule_notifications') return this.scheduleTools.setNotifications(args.id, args.enabled)
      if (name === 'add_schedule') return this.scheduleTools.add(args)
      if (name === 'list_schedules') return this.scheduleTools.list(args.offset)
      if (name === 'search_schedules') return this.scheduleTools.search(args.query, args.offset)
      if (name === 'change_schedule') return this.scheduleTools.change(args.id, args.occurrenceDate, args)
      if (name === 'mark_schedule') return this.scheduleTools.mark(args.id, args.date, args.state)
      if (name === 'drop_schedule') return this.scheduleTools.drop(args.id, args.date)
      if (name === 'start_schedule') return this.scheduleTools.start(id, args.id, args.date)
      if (name === 'complete_schedule') return this.scheduleTools.mark(args.id, args.date, 'complete')
    }
    if (this.addonTools && Object.hasOwn(this.addonTools, name)) return this.addonTools[name](id, args)
    if (name === 'switch_lead') return this.switchLead(id, args.provider, args.model, args.account)
    if (name === 'keep_team') return this.keepTeam(id)
    if (name === 'dispatch_tasks') {
      const { leadId } = this.context(id)
      const keepVersion = this.keepReadVersion(id)
      const accounts = await this.teamAccounts(leadId, { fresh: true })
      id = this.resolve(id)
      const mode = this.updateTeamMode(id, this.context(id).leadId, accounts, { keepVersion, fresh: true, forAI: true })
      if (mode.phase === 'waiting') {
        log.info('orchestra', `dispatch refused ${id}: waiting for user choice`)
        throw new Error('Waiting for the user to choose how to use the team. Do not assign new tasks. You can continue existing tasks.')
      }
      if (mode.teammateId) {
        const selected = this.accounts.get(mode.teammateId)
        if (!accounts.some(row => row.account.id === selected.id && usageKnown(row.usage))) {
          throw new Error(`Usage unknown for the selected teammate ${selected.id}. New assignments are unavailable.`)
        }
        if (Array.isArray(args.tasks) && args.tasks.some((task: TaskInput) => {
          const requested = typeof task?.worker === 'string' ? task.worker.trim() : undefined
          return requested && requested !== selected.id && requested.toLowerCase() !== selected.provider
        })) throw new Error(`Only the selected teammate ${selected.id} can receive new tasks. Omit worker or specify this account.`)
      }
      if (mode.solo) {
        log.info('orchestra', `dispatch refused ${id}: solo keep=${mode.keep} (${mode.reasons.join(', ')})`)
        const guidance = mode.keep ? keepTeamInstruction(readWorkerRules(this.userData).teammateStopPercent) : 'Call keep_team if the user asks to keep using the team past the assignment threshold.'
        throw new Error(`Solo mode (${mode.reasons.join(', ')}). Handle this yourself. ${guidance}`)
      }
      return this.dispatch(id, args.tasks, this.candidatesWithUsage(accounts))
    }
    if (name === 'continue_task') return this.continue(id, args.taskId, args.prompt)
    if (name === 'task_status') {
      const taskId = args?.taskId
      const tasks = this.status(id, taskId).filter(task => taskId || unfinished(task.status)).map(task => {
        const worker = this.workers.get(task.id)
        if (task.status !== 'running' || !(worker?.stopping || worker?.stopError)) return task
        return { ...task, stopping: !worker.stopError, stopError: worker.stopError }
      })
      const [task] = tasks
      if (!taskId || !task || task.status === 'running') return tasks
      const { text, undeclaredFiles } = await this.fetchResult(id, task)
      return [{ ...task, result: text, ...(undeclaredFiles && { undeclaredFiles }) }]
    }
    if (name === 'wait_task') return this.wait(id, args.taskId, args.timeoutSeconds)
    if (name === 'cancel_task') {
      await this.cancel(id, args.taskId)
      return { cancelled: this.status(id, args.taskId)[0]?.status === 'cancelled' }
    }
    if (name === 'set_team_excluded') return this.setTeamExcluded(id, args.accountIds, args.excluded)
    if (name === 'get_usage') {
      const { autoExcluded } = await this.teamMode(id, undefined, undefined, true)
      return Promise.all((await this.accounts.list()).map(async row => ({
        accountId: row.account.id, provider: row.account.provider, name: row.account.name, login: row.login, teamExcluded: this.accounts.teamExcludedIds().has(row.account.id),
        ...(autoExcluded[row.account.id] ? { autoExcluded: autoExcluded[row.account.id] } : {}),
        usage: row.login === 'ok' ? await this.accounts.usage(row.account.id, { fresh: true }).catch(() => null) : null
      })))
    }
    if (name === 'view_browser' || name === 'use_browser') {
      if (!this.useBrowser) throw new Error('The Han-ul browser is unavailable.')
      return this.useBrowser(id, name, args, workerProjectId)
    }
    if (name === 'open_url' || name === 'open_preview') {
      if (this.openResult) return this.openResult(id, name, name === 'open_url' ? args.url : args.path, args.external === true, workerProjectId)
      if (name === 'open_url' && args.external === true) {
        const url = new URL(args.url)
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS URLs are supported.')
        await this.openUrl(url.href)
        return { opened: true, kind: 'external', url: url.href }
      }
      throw new Error('Cannot open this result in Han-ul.')
    }
    throw new Error('Unknown tool.')
  }
  status(id: string, taskId?: string): Task[] {
    id = this.resolve(id)
    return (taskId ? this.db.prepare('SELECT * FROM tasks WHERE conversation_id=? AND id=?').all(id, taskId)
      : this.db.prepare('SELECT * FROM tasks WHERE conversation_id=?').all(id)) as Task[]
  }
  workerView(id: string, action?: WorkerTabAction): WorkerViewState {
    id = this.resolve(id)
    const rows = this.db.prepare(`SELECT t.id, t.title, t.status, t.started_at, t.ended_at, a.provider, a.name, s.model
      FROM tasks t LEFT JOIN accounts a ON a.id=t.worker_account_id LEFT JOIN sessions s ON s.id=t.session_id
      WHERE t.conversation_id=? ORDER BY t.started_at, t.rowid`).all(id) as
      (Pick<Task, 'id' | 'title' | 'status' | 'started_at' | 'ended_at'> & { provider: Provider | null; name: string | null; model: string | null })[]
    const tabs = workerTabs(this.db, id, new Set(rows.map(row => row.id)), action)
    if (action && action.type !== 'lead') log.info('worker-view', `tab ${action.type} ${id} ${action.taskId}`)
    return { tabs, tasks: rows.map(row => {
      const worker = this.workers.get(row.id)
      return {
        id: row.id, title: row.title, status: row.status, startedAt: row.started_at, endedAt: row.ended_at ?? undefined,
        provider: row.provider ?? worker?.account?.provider, accountName: row.name ?? worker?.account?.name,
        model: row.model ?? worker?.model, waitingPermission: this.waitingPermissions.has(row.id),
        ...(row.status === 'running' ? { workActivity: this.taskWork(row.id) } : {})
      }
    }) }
  }
  async workerHistory(id: string, taskId: string): Promise<WorkerHistory> {
    return logOp('worker-view', `read ${taskId}`, async () => {
      const [task] = this.status(id, taskId)
      if (!task) throw new Error(t('ai:taskMissing'))
      const row = this.db.prepare(`SELECT s.provider_session_id, a.id, a.provider, a.name, a.home
        FROM sessions s JOIN accounts a ON a.id=s.account_id
        WHERE s.id=? AND s.account_id=? AND s.conversation_id=? AND s.role='worker' AND s.cleaned_at IS NULL`)
        .get(task.session_id, task.worker_account_id, task.conversation_id) as (Account & { provider_session_id: string }) | undefined
      const result = task.status === 'running' ? undefined : this.results.get(task.id)
      let messages: WorkerHistory['messages'] = null
      if (row) {
        try { messages = await readSession(this.db, row, row.provider_session_id, this.context(task.conversation_id).cwd, true) }
        catch (e) { log.warn('worker-view', `official history ${taskId}: ${String(e)}`) }
        const states = row.provider === 'codex' ? this.workers.get(taskId)?.session?.subagents?.() : undefined
        if (states && messages) messages = messages.map(message => message.activity
          ? { ...message, activity: withCodexAgentStates(message.activity, id => states.get(id)) }
          : message)
      }
      return {
        files: JSON.parse(task.files),
        messages: messages?.length ? messages : null,
        result: result && { text: result.text, files: result.files }
      }
    })
  }
  private async resultText(task: Task): Promise<string | undefined> {
    const result = this.results.get(task.id)
    if (result) return result.text
    const row = this.db.prepare('SELECT provider_session_id FROM sessions WHERE id=?').get(task.session_id) as { provider_session_id: string } | undefined
    if (!row || !task.worker_account_id) return
    try {
      const messages = await sessionService(this.db).readMessages(this.accounts.get(task.worker_account_id), row.provider_session_id, this.context(task.conversation_id).cwd)
      return messages?.findLast(message => message.role === 'lead')?.text
    } catch (e) { log.warn('orchestra', `read result ${task.id}: ${String(e)}`) }
  }
  private async fetchResult(id: string, task: Task) {
    const message = this.results.get(task.id)
    const text = message?.text ?? await this.resultText(task)
    // 받은 것으로 확정할지는 대화가 정한다(리드 턴이 끝까지 마쳐야 전달됨, 취소·오류면 자동 전달로 다시 보낸다)
    if (message) this.delivered(id, message)
    return { text, undeclaredFiles: message?.undeclaredFiles }
  }
  hasRunningTasks(id: string): boolean {
    id = this.resolve(id)
    return [...this.workers.values()].some(worker => worker.task.conversation_id === id && worker.busy) ||
      !!this.db.prepare("SELECT 1 FROM tasks WHERE conversation_id=? AND status IN ('running','question')").get(id)
  }
  taskActivity(): { workers: number; questions: number } {
    const counts = this.db.prepare(`SELECT COUNT(CASE WHEN status='running' THEN 1 END) AS workers,
      COUNT(CASE WHEN status='question' THEN 1 END) AS questions FROM tasks WHERE status IN ('running','question')`)
    return counts.get() as { workers: number; questions: number }
  }
  async deleteConversation(id: string): Promise<void> {
    id = this.resolve(id)
    await logOp('orchestra', `delete conversation ${id}`, async () => {
      for (const task of this.status(id)) {
        await this.cancel(id, task.id)
        const worker = this.workers.get(task.id)
        if (worker) {
          clearTimeout(worker.timer)
          await this.closeProcess(worker, 'replace worker')
          if (worker.endpoint) this.bridge.revoke(worker.endpoint)
        }
        this.workers.delete(task.id)
        this.results.delete(task.id)
        for (const wake of [...this.waiters.get(task.id) ?? []]) wake()
        this.waiters.delete(task.id)
      }
      const endpoint = this.endpoints.get(id)
      if (endpoint) this.bridge.revoke(endpoint)
      this.endpoints.delete(id)
      // 저장된 리드 도구 연결 키도 지운다(지운 대화의 키로 더 이상 불리지 않게)
      const removed = this.db.prepare('DELETE FROM mcp_endpoints WHERE conversation_id=?').run(id).changes
      log.info('orchestra', `delete conversation ${id}: ${removed} endpoint keys removed`)
    })
  }
  /** 기다려서 받기: 끝남·오류·중지·질문까지 기다렸다가 상태와 결과(또는 질문)를 돌려준다. 시간이 다 되면 지금 상태만 돌려준다. */
  async wait(id: string, taskId: string, timeoutSeconds?: number): Promise<{ taskId: string; title: string; status: Task['status']; result?: string; question?: string; timedOut?: boolean; undeclaredFiles?: string[] }> {
    if (typeof taskId !== 'string' || !taskId) throw new Error('Provide the task ID.')
    const seconds = Math.min(Math.max(Number.isFinite(timeoutSeconds) ? Number(timeoutSeconds) : 600, 1), 1800)
    const started = Date.now()
    const current = () => { const t = this.status(id, taskId)[0]; if (!t) throw new Error('Task not found.'); return t }
    let task = current()
    const settled = (t: Task) => {
      const worker = this.workers.get(t.id)
      if (worker?.stopError && worker.execTurn?.processPending()) return true
      return t.status !== 'running' && !worker?.busy
    }
    if (!settled(task)) {
      await new Promise<void>(resolve => {
        const set = this.waiters.get(taskId) ?? new Set<() => void>()
        const done = () => { clearTimeout(timer); clearInterval(poll); set.delete(done); if (!set.size) this.waiters.delete(taskId); resolve() }
        const timer = setTimeout(done, seconds * 1000)
        // 앱 재시작 등으로 결과 알림 없이 상태가 바뀐 경우도 잡는다.
        const poll = setInterval(() => { try { if (settled(current())) done() } catch { done() } }, 1000)
        set.add(done); this.waiters.set(taskId, set)
      })
      task = current()
    }
    log.info('orchestra', `wait_task ${taskId} ${task.status} ${Date.now() - started}ms`)
    const stopError = this.workers.get(taskId)?.stopError
    if (task.status === 'running' && stopError) throw new Error(stopError)
    if (task.status === 'running') return { taskId, title: task.title, status: task.status, timedOut: true }
    const { text, undeclaredFiles } = await this.fetchResult(id, task)
    return { taskId, title: task.title, status: task.status, ...(task.status === 'question' ? { question: text } : { result: text }), ...(undeclaredFiles && { undeclaredFiles }) }
  }
  dispatch(id: string, tasks: TaskInput[], candidates?: Candidate[]): { taskIds: string[] } {
    id = this.resolve(id)
    if (this.stopped) throw new Error(t('ai:shuttingDown'))
    if (!Array.isArray(tasks) || !tasks.length) throw new Error('Provide tasks to assign.')
    const { cwd, projectId, leadId } = this.context(id)
    const paths = new Map<string, string>()
    const prompts = new Set([...this.workers.values()].filter(w => (w.busy || w.task.status === 'question') && w.task.conversation_id === id).map(w => w.prompt))
    const occupied = this.db.prepare("SELECT t.files, t.title, p.path AS cwd FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.status IN ('running','question')").all() as { files: string; title: string; cwd: string }[]
    for (const task of occupied) for (const file of JSON.parse(task.files)) paths.set(realAbsolute(path.resolve(task.cwd, file)).toLowerCase(), task.title)
    for (const task of tasks) {
      if (!task || typeof task.title !== 'string' || !task.title.trim() || /[\r\n]/.test(task.title) || typeof task.prompt !== 'string' || !task.prompt.trim()
        || !Array.isArray(task.files) || !task.files.every(f => typeof f === 'string' && f.trim())
        || (task.worker !== undefined && typeof task.worker !== 'string') || (task.model !== undefined && typeof task.model !== 'string') || (task.effort !== undefined && typeof task.effort !== 'string')) throw new Error('Check the title, prompt and files.')
      // 도구 입력에 없는 키(예: provider)는 조용히 무시되면 자동 배정으로 엉뚱한 계정이 맡으므로 거부한다
      const unknown = Object.keys(task).filter(key => !DISPATCH_KEYS.has(key))
      if (unknown.length) {
        log.warn('orchestra', `dispatch rejected unknown keys: ${unknown.join(',')}`)
        throw new Error(`Unknown fields: ${unknown.join(', ')}. Use worker to specify Claude, Codex or an account ID.`)
      }
      if (task.readOnly !== undefined && typeof task.readOnly !== 'boolean') throw new Error('readOnly must be true or false.')
      if (!task.files.length && !task.readOnly) throw new Error('If files is empty, set readOnly to true.')
      if (task.files.length && task.readOnly) throw new Error('A readOnly task cannot list files to edit.')
      const selected = task.worker?.trim()
      if (task.worker !== undefined && (!selected || (!['codex', 'claude'].includes(selected.toLowerCase()) &&
        !this.db.prepare('SELECT 1 FROM accounts WHERE id=?').get(selected)))) {
        throw new Error('Use Claude, Codex or a registered account ID for worker. Omit worker for automatic selection.')
      }
      const prompt = normalizePrompt(task.prompt)
      for (const file of new Set(task.files)) {
        const absolute = realAbsolute(path.resolve(cwd, file)).toLowerCase()
        if (paths.has(absolute)) throw new Error(`File already assigned: ${file} (task: ${paths.get(absolute)})`)
        paths.set(absolute, task.title)
      }
      if (prompts.has(prompt)) throw new Error('This request is already running. Wait for the current task.')
      prompts.add(prompt)
    }
    const workers = this.db.transaction(() => tasks.map(input => {
      const task: Task = { id: randomUUID(), conversation_id: id, worker_account_id: null, session_id: null, title: input.title, files: JSON.stringify(input.files), status: 'running', started_at: Date.now(), ended_at: null }
      this.db.prepare('INSERT INTO tasks (id,conversation_id,project_id,lead_account_id,worker_account_id,session_id,title,files,status,started_at,ended_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(task.id, id, projectId, leadId, null, null, task.title, task.files, task.status, task.started_at, null)
      const worker: Worker = { requestId: this.requestId(id), task, rowId: randomUUID(), busy: true, cancelled: false, prompt: normalizePrompt(input.prompt) }
      this.workers.set(task.id, worker)
      return { worker, input }
    }))()
    for (const { worker, input } of workers) {
      try { this.onDispatch(id, worker.task.title, worker.task.id) }
      catch (e) { log.warn('orchestra', `dispatch notice ${worker.task.id}: ${String(e)}`) }
      this.progress(worker, { t: 'task', status: 'running' })
      // Start the worker after the MCP response is produced.
      worker.work = new Promise<void>(ok => setImmediate(ok)).then(() => turnTiming.run(new TurnTiming(`worker ${worker.task.id}`), () => this.run(worker, input.prompt, input.worker, input.model, input.effort, candidates)))
        .catch(e => log.error('orchestra', `task ${worker.task.id}: ${String(e)}`))
    }
    return { taskIds: workers.map(w => w.worker.task.id) }
  }
  continue(id: string, taskId: string, prompt: string): { taskId: string } {
    id = this.resolve(id)
    if (this.stopped) throw new Error(t('ai:shuttingDown'))
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Provide a follow-up prompt.')
    const task = this.status(id, taskId)[0]
    if (!task) throw new Error('Task not found.')
    let worker = this.workers.get(taskId)
    if (worker?.busy || task.status === 'running') throw new Error('Task already running.')
    if (codexExecControl(worker?.session)?.processPending()) throw new Error('The previous Codex task is still running.')
    if (task.worker_account_id && this.stoppingAccount(task.worker_account_id)) throw new Error(t('ai:codexPending'))
    // Reacquire file ownership before a follow-up, including tasks resumed after an app restart.
    const { cwd } = this.context(id)
    const files: string[] = JSON.parse(task.files)
    const busy = this.db.prepare("SELECT t.files, p.path AS cwd FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.status IN ('running','question') AND t.id<>?").all(taskId) as { files: string; cwd: string }[]
    if (busy.some(t => (JSON.parse(t.files) as string[]).some(f => files.some(file => realAbsolute(path.resolve(cwd, file)).toLowerCase() === realAbsolute(path.resolve(t.cwd, f)).toLowerCase())))) throw new Error('Another teammate has this file.')
    if (!worker) {
      const session = task.session_id ? this.db.prepare('SELECT * FROM sessions WHERE id=? AND cleaned_at IS NULL').get(task.session_id) as { id: string; provider_session_id: string; model: string } | undefined : undefined
      if (!session || !task.worker_account_id) throw new Error('Cannot resume this task session.')
      worker = { task, account: this.accounts.get(task.worker_account_id), rowId: session.id, providerId: session.provider_session_id, model: session.model, busy: false, cancelled: false }
      this.workers.set(taskId, worker)
    }
    clearTimeout(worker.timer); worker.timer = undefined
    worker.prompt = normalizePrompt(prompt)
    worker.cancelled = false; worker.execTurn = undefined; worker.stopping = undefined; worker.stopError = undefined; worker.question = undefined; worker.busy = true
    this.results.delete(taskId)
    this.setStatus(worker, 'running')
    this.progress(worker, { t: 'task', status: 'running' })
    worker.work = turnTiming.run(new TurnTiming(`worker ${worker.task.id}`), () => this.run(worker, prompt))
      .catch(e => log.error('orchestra', `task ${worker.task.id}: ${String(e)}`))
    return { taskId }
  }
  private setStatus(worker: Worker, status: Task['status']): void {
    worker.task.status = status; worker.task.ended_at = unfinished(status) ? null : Date.now()
    this.db.prepare('UPDATE tasks SET status=?, ended_at=? WHERE id=?').run(status, worker.task.ended_at, worker.task.id)
  }
  private progress(worker: Worker, event: ChatEvent['event']): void {
    this.onProgress({ conversationId: worker.task.conversation_id, taskId: worker.task.id, taskTitle: worker.task.title,
      requestId: worker.requestId, accountName: worker.account?.name, workerModel: worker.model, provider: worker.account?.provider, event, version: 0 })
  }
  private persist(worker: Worker): void {
    if (!worker.session?.sessionId) return
    worker.providerId = worker.session.sessionId
    this.db.prepare("INSERT INTO sessions(id,conversation_id,account_id,role,provider_session_id,model,created_at) VALUES(?,?,?,'worker',?,?,?) ON CONFLICT(id) DO UPDATE SET provider_session_id=excluded.provider_session_id")
      .run(worker.rowId, worker.task.conversation_id, worker.account!.id, worker.providerId, worker.model, Date.now())
    worker.task.session_id = worker.rowId
    this.db.prepare('UPDATE tasks SET session_id=?,worker_account_id=? WHERE id=?').run(worker.rowId, worker.account!.id, worker.task.id)
  }
  /** 대화 권한 선택이 원래 설정 파일을 바꿨을 때 그 계정의 실행 중 워커에 공식 명령으로 바로 적용한다 */
  async applyPermissionMode(accountId: string, mode: string): Promise<void> {
    for (const worker of this.workers.values()) {
      if (worker.account?.id !== accountId || !worker.session?.setPermissionMode) continue
      await worker.session.setPermissionMode(mode).catch(e => log.warn('orchestra', `permission ${worker.task.id}: ${String(e)}`))
    }
  }
  private async permission(worker: Worker, request: PermissionRequest) {
    const conversationId = this.resolve(worker.task.conversation_id)
    request = { ...request, taskTitle: worker.task.title }
    if (worker.cancelled || this.stopped || !worker.busy) return this.permissions.deny(request, 'worker inactive', conversationId)
    this.persist(worker)
    const files: string[] = JSON.parse(worker.task.files)
    const raw = request.raw as any
    const { cwd } = this.context(worker.task.conversation_id)
    const requested: string[] = raw.input?.file_path ? [raw.input.file_path] : Array.isArray(raw.changes) ? raw.changes.flatMap((c: any) => c.path ? [c.path] : []) : raw.changes ? Object.keys(raw.changes) : []
    if (request.kind === 'file' && request.tool !== 'Read' && (!requested.length || requested.some(f => !files.some(file => realAbsolute(path.resolve(cwd, file)).toLowerCase() === realAbsolute(path.resolve(cwd, f)).toLowerCase())))) return this.permissions.deny(request, 'outside assigned files', conversationId)
    const id = worker.task.id
    const pending = this.permissions.request(request, conversationId)
    this.waitingPermissions.set(id, (this.waitingPermissions.get(id) ?? 0) + 1)
    this.progress(worker, { t: 'workerPermission' })
    try { return await pending }
    finally {
      const remaining = (this.waitingPermissions.get(id) ?? 1) - 1
      if (remaining) this.waitingPermissions.set(id, remaining)
      else this.waitingPermissions.delete(id)
      this.progress(worker, { t: 'workerPermission' })
    }
  }
  private async run(worker: Worker, prompt: string, requested?: string, model?: string, effort?: string, candidates?: Candidate[]): Promise<void> {
    const task = worker.task
    const startedAt = performance.now()
    let text = '', status: Task['status'] = 'done'
    let changes: FileChanges | undefined
    try {
      changes = new FileChanges(this.context(task.conversation_id).cwd)
      await logOp('orchestra', `task ${worker.task.id}`, async () => {
        await worker.closing
        if (worker.cancelled || this.stopped) return
        if (!worker.account) {
          const { leadMarginPercent, freeAccountsFirst, unlimitedAccountsFirst } = readWorkerRules(this.userData)
          const leadId = this.context(task.conversation_id).leadId
          const keepVersion = this.keepReadVersion(task.conversation_id)
          const available = candidates ?? await this.candidates(leadId, true)
          // 도구는 배정 전 판단을 마쳤고, 직접 배정은 이번 조회와 현재 규칙으로 판단한다.
          const mode = candidates ? this.modes.get(task.conversation_id)! : this.updateTeamMode(
            task.conversation_id, leadId, available.map(row => ({ ...row, login: 'ok' })), { keepVersion, fresh: true }
          )
          const picked = chooseWorker(this.assignable(mode, available, leadId), leadId, requested, leadMarginPercent, freeAccountsFirst, unlimitedAccountsFirst, mode.phase === 'continue')
          if (!picked) { this.notice(task.conversation_id, t('ai:unavailableTeam')); throw new Error(requested ? `Cannot assign ${requested}. Check sign-in and usage limits.` : 'No eligible account.') }
          worker.account = picked.account; worker.model = model ?? picked.account.workerModel; worker.effort = effort ?? this.accounts.get(picked.account.id).workerEffort
          if (worker.effort !== 'default' && !(await this.adapters[worker.account.provider].listEfforts?.(worker.account) ?? ['default']).includes(worker.effort!)) throw new Error('Check the reasoning effort for the assigned AI.')
          if (worker.model !== 'default' && !(await this.adapters[worker.account.provider].listModels(worker.account)).includes(worker.model!)) throw new Error(`This account cannot use model ${worker.model}.`)
          this.db.prepare('UPDATE tasks SET worker_account_id=? WHERE id=?').run(worker.account.id, worker.task.id)
          worker.task.worker_account_id = worker.account.id
        }
        if (worker.cancelled || this.stopped) return
        if (!worker.session) {
          this.progress(worker, { t: 'task', status: 'running' })
          if (!worker.endpoint) worker.endpoint = await this.bridge.endpoint('worker', async (name, args) => {
            if (name === 'ask_lead') {
              if (typeof args.question !== 'string' || !args.question.trim()) throw new Error('Enter a question.')
              worker.question = args.question
              log.info('orchestra', `task ${worker.task.id} question received`)
              return 'Question sent. End this turn and wait for the lead to reply.'
            }
            if (name === 'open_url' || name === 'open_preview' || name === 'view_browser' || name === 'use_browser') {
              const project = this.db.prepare('SELECT project_id AS projectId FROM tasks WHERE id=?').get(task.id) as { projectId: string | null } | undefined
              return this.call(task.conversation_id, name, args, project?.projectId ?? null)
            }
            return this.call(task.conversation_id, name, args)
          })
          const global = launchRules(this.db, worker.account)
          const instructions = [WORKER_INSTRUCTIONS, global].filter(Boolean).join('\n\n')
          worker.session = await this.adapters[worker.account.provider].open({ acc: worker.account, cwd: this.context(task.conversation_id).cwd, get conversationId() { return task.conversation_id }, role: 'worker', resumeId: worker.providerId,
            model: worker.model, effort: worker.effort, instructions, instructionsFile: writeInstructions(this.userData, worker.rowId, instructions), mcpServers: [worker.endpoint] })
          worker.session.onPermission(r => this.permission(worker, r))
          const publishWork = () => this.progress(worker, { t: 'workActivity', activity: this.taskWork(task.id) })
          worker.session.onSubagents?.(publishWork)
          onClaudeBackgroundChanged(worker.session, publishWork)
        }
        if (worker.session) {
          turnTiming.getStore()?.mark('process-ready')
          // 원래 설정 파일 값으로 시작한다(밖에서 바뀌었어도 이번 턴부터 따른다)
          await syncSessionPermission(worker.account, worker.session)
        }
        this.persist(worker)
        if (worker.cancelled || this.stopped) return
        events.emit('task.started', { conversationId: task.conversation_id, taskId: worker.task.id })
        if (worker.cancelled || this.stopped) return
        worker.execTurn = codexExecControl(worker.session)
        const attached = worker.account.provider === 'codex' ? this.workerImages(task.conversation_id, prompt) : []
        const validated = attached.length ? prepareAttachments(attached, this.userData) : undefined
        const images = validated?.images.map(image => {
          if (!image.path.includes(',')) return image
          // Codex CLI treats commas as image separators, even inside one argv value.
          const id = this.resolve(task.conversation_id)
          const directory = path.join(this.userData, 'attachments', id)
          if (directory.includes(',')) throw new Error(t('ai:imageComma'))
          mkdirSync(directory, { recursive: true })
          this.db.prepare('INSERT OR IGNORE INTO attachment_roots VALUES(?,?)').run(id, id)
          const file = path.join(directory, randomUUID() + path.extname(image.path))
          copyFileSync(image.path, file)
          return { ...image, path: file }
        })
        const instruction = `Task: ${worker.task.title}\nFiles to edit: ${worker.task.files}\n${prompt}`
        const input = images?.length ? (() => {
          const existing = attachmentsFrom(instruction)
          const other = existing.attachments?.filter(file => !attached.some(image => image.path === file.path)) ?? []
          const recorded = images.map((image, index) => ({ ...attached[index], path: image.path }))
          return attachmentBlock(existing.text, [...other, ...recorded], this.context(task.conversation_id).cwd)
        })() : instruction
        for await (const event of worker.session.send(input, images?.length ? { images } : undefined)) {
          turnTiming.getStore()?.mark('first-event')
          if (event.t === 'text') turnTiming.getStore()?.mark('first-text')
          this.persist(worker)
          this.progress(worker, event)
          if (event.t === 'text') text += event.delta
          if (event.t === 'done') {
            text = event.text
            if (!worker.cancelled && !this.stopped) this.accounts.unblock(worker.account.id)
          }
          if (event.t === 'error') {
            const blocked = event.blocked ?? await this.adapters[worker.account.provider].failureBlock?.(worker.account, worker.session.sessionId)
            if (blocked) this.accounts.block(worker.account.id, blocked)
            throw new Error(blocked ? t('ai:blockedAccount', { name: worker.account.name, reason: blocked.reason, message: event.message }) : event.message)
          }
          if (event.t === 'file') changes!.add(event.path, event.change)
          if (event.t === 'tool') events.emit('tool.used', { conversationId: task.conversation_id, name: event.name, phase: event.phase })
        }
      })
      if (worker.question) {
        status = 'question'
        text = worker.question
        log.info('orchestra', `task ${worker.task.id} ended with question ${Math.round(performance.now() - startedAt)}ms`)
      }
    } catch (e) { status = 'error'; text = String(e); this.progress(worker, { t: 'error', code: 'other', message: text }) }
    finally {
      const exec = worker.execTurn ?? codexExecControl(worker.session)
      if (worker.stopError && !this.stopped) { status = 'error'; text = worker.stopError }
      else if ((worker.cancelled || this.stopped) && !worker.execTurn?.terminal()) status = this.stopped ? 'stopped' : 'cancelled'
      const finish = async (step: string, fn: () => unknown) => {
        try { await fn() } catch (e) { log.error('orchestra', `finish ${worker.task.id} ${step}: ${String(e)}`) }
      }
      await finish('permissions', () => { if (worker.session) this.permissions.denySession(worker.session.sessionId) })
      if (this.stopped || worker.cancelled || status === 'error') {
        const closing = () => finish('close', () => this.closeProcess(worker, status))
        if (exec) void closing()
        else await closing()
      }
      else if (worker.session) worker.timer = setTimeout(() => { worker.timer = undefined; void this.closeProcess(worker).catch(e => log.error('orchestra', String(e))) }, 10 * 60 * 1000)
      let files: ResultFile[] = []
      await finish('files', () => { files = changes?.list() ?? [] })
      let undeclaredFiles: string[] = []
      await finish('audit', () => { undeclaredFiles = this.auditChanges(worker.task, files) })
      const message: TaskMessage = { task: worker.task, accountId: worker.account?.id ?? null, kind: status === 'question' ? 'task_question' : 'task_result', text, files,
        ...(undeclaredFiles.length && { undeclaredFiles }) }
      this.results.set(worker.task.id, message)
      if (!exec) worker.busy = false
      await finish('status', () => this.setStatus(worker, status))
      await finish('idle', () => this.progress(worker, { t: 'idle', status: status === 'error' ? 'error' : status === 'done' ? 'done' : status === 'question' ? 'question' : 'stopped' }))
      await finish('event', () => events.emit('task.finished', { conversationId: task.conversation_id, taskId: worker.task.id, status, title: worker.task.title, provider: worker.account?.provider, question: worker.question }))
      // 도구로 이미 받았어도 대화에 넘긴다: 받은 턴이 취소·오류로 끝나면 대화가 자동 전달로 다시 보낸다
      if (!this.stopped) await finish('result', () => this.result(message))
      worker.busy = false
      for (const wake of [...this.waiters.get(worker.task.id) ?? []]) wake()
    }
  }
  private auditChanges(task: Task, files: ResultFile[]): string[] {
    // 미리 허용된 원래 AI 명령은 한울을 거치지 않으므로 실제 변경 비교가 마지막 안전망이다.
    const cwd = this.context(task.conversation_id).cwd
    const declared = (JSON.parse(task.files) as string[]).map(f => realAbsolute(path.resolve(cwd, f)).toLowerCase())
    const actual = files.map(f => ({ file: f.path, key: realAbsolute(path.resolve(cwd, f.path)).toLowerCase() }))
    const outside = actual.filter(f => !declared.some(entry => isInside(entry, f.key))).map(f => f.file)
    if (outside.length) log.warn('orchestra', `task ${task.id} 선언 밖 변경 파일: ${JSON.stringify(outside)}`)
    // 최근 작업은 완료 후 10분까지 비교한다.
    const others = this.db.prepare(`SELECT t.*, p.path AS cwd FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.id<>? AND (t.ended_at IS NULL OR t.ended_at>=?)`).all(task.id, task.started_at - 10 * 60 * 1000) as (Task & { cwd: string })[]
    for (const other of others) {
      const otherFiles = [...JSON.parse(other.files) as string[], ...(this.results.get(other.id)?.files ?? []).map(f => f.path)]
      const keys = new Set(otherFiles.map(f => realAbsolute(path.resolve(other.cwd, f)).toLowerCase()))
      const overlap = actual.filter(f => keys.has(f.key))
      if (overlap.length) this.notice(task.conversation_id, t('ai:overlap', { files: overlap.map(f => f.file).join(', '), first: task.title, second: other.title }))
    }
    return outside
  }
  private async closeProcess(worker: Worker, reason = 'idle'): Promise<void> {
    if (worker.closing) return worker.closing
    const session = worker.session
    try { this.persist(worker) } catch (e) { log.error('orchestra', `close persist ${worker.task.id}: ${String(e)}`) }
    const exec = codexExecControl(session)
    if (!exec) worker.session = undefined
    if (session) {
      this.permissions.denySession(session.sessionId)
      // Explicit removal must join the process even after a terminal result was published.
      const confirmExit = exec && ['cancel', 'close account', 'replace worker'].includes(reason)
      worker.closing = logOp('orchestra', `close ${reason} ${worker.task.id}`, () =>
        confirmExit ? session.cancel() : session.close(`worker ${reason}`))
      try {
        await worker.closing
        if (exec && !exec.processPending()) worker.session = undefined
        else if (exec && reason === 'cleanup') throw new Error(t('ai:codexPending'))
      } finally { worker.closing = undefined }
    }
  }
  async cancel(id: string, taskId: string): Promise<void> {
    const task = this.status(id, taskId)[0]
    if (!task) throw new Error('Task not found.')
    const worker = this.workers.get(taskId)
    if (!unfinished(task.status)) return
    if (worker) {
      const exec = codexExecControl(worker.session)
      if (worker.busy && worker.execTurn?.terminal()) { await worker.work; return }
      if (worker.stopping) return worker.stopping
      worker.cancelled = true; clearTimeout(worker.timer)
      if (worker.session) this.permissions.denySession(worker.session.sessionId)
      if (exec && worker.busy) {
        worker.stopError = undefined
        worker.stopping = this.closeProcess(worker, 'cancel').then(() => worker.work).catch(error => {
          if (this.stopped) throw error
          worker.stopping = undefined
          worker.stopError = t('ai:codexStopFailed')
          log.error('orchestra', `cancel close ${taskId}: ${String(error)}`)
          this.progress(worker, { t: 'workActivity', activity: this.taskWork(taskId) })
          for (const wake of [...this.waiters.get(taskId) ?? []]) wake()
          throw new Error(worker.stopError)
        })
        this.progress(worker, { t: 'workActivity', activity: this.taskWork(taskId) })
        return worker.stopping
      }
      await worker.session?.cancel().catch(e => log.error('orchestra', `cancel ${taskId}: ${String(e)}`))
      await this.closeProcess(worker, 'cancel').catch(e => log.error('orchestra', `cancel close ${taskId}: ${String(e)}`))
      await worker.work
    }
    this.db.prepare("UPDATE tasks SET status='cancelled',ended_at=? WHERE id=? AND status IN ('running','question')").run(Date.now(), taskId)
  }
  /** 지금 일하는 중인 계정들(팀 표시: 일하는 중) */
  workingAccounts(): string[] {
    return [...this.workers.values()].filter(w => w.task.status === 'running').map(w => w.account?.id ?? w.task.worker_account_id).filter((id): id is string => !!id)
  }
  taskAccountId(taskId: string): string | undefined {
    const worker = this.workers.get(taskId)
    return worker?.account?.id ?? worker?.task.worker_account_id ?? undefined
  }
  taskWork(taskId: string): WorkActivity {
    const worker = this.workers.get(taskId)
    if (worker?.task.status !== 'running') return {}
    if (worker.stopError) return { stopFailed: true }
    if (worker.stopping) return { stopping: true }
    const tasks = claudeTaskActivity(worker.session)
    const subagents = tasks?.subagents ?? [...worker.session?.subagents?.().values() ?? []].filter(status => status === 'started').length
    const background = tasks?.background
    const waiting = tasks?.waiting ?? worker.execTurn?.waitingForChildren()
    return { worker: !waiting || !(subagents || background), subagents, background }
  }
  accountWork(accountId: string): WorkActivity {
    return combineWorkActivity([...this.workers.keys()].flatMap(id => this.taskAccountId(id) === accountId ? [this.taskWork(id)] : []))
  }
  /** 계정 제거 시 이전 로그아웃으로 프로세스가 닫힌 질문까지 취소한다. */
  async cancelAccountQuestions(accountId: string): Promise<void> {
    const questions = this.db.prepare("SELECT id, conversation_id, title FROM tasks WHERE worker_account_id=? AND status='question'")
      .all(accountId) as Pick<Task, 'id' | 'conversation_id' | 'title'>[]
    for (const { id: taskId, conversation_id: conversationId, title } of questions) {
      await this.cancel(conversationId, taskId)
      log.info('orchestra', `cancel question ${taskId} on account removal ${accountId}`)
      this.onProgress({ conversationId, taskId, taskTitle: title, event: { t: 'idle', status: 'stopped' }, version: 0 })
      events.emit('task.finished', { conversationId, taskId, title, status: 'cancelled' })
    }
  }
  /** 이 계정의 워커 작업을 멈추고 프로세스를 닫는다(계정 연결 끊기·지우기 전) */
  async closeAccount(accountId: string): Promise<void> {
    for (const worker of [...this.workers.values()].filter(w => w.account?.id === accountId || w.task.worker_account_id === accountId)) {
      if (worker.busy && codexExecControl(worker.session)) await this.cancel(worker.task.conversation_id, worker.task.id)
      else if (worker.busy) await this.cancel(worker.task.conversation_id, worker.task.id).catch(e => log.warn('orchestra', `close account cancel ${worker.task.id}: ${String(e)}`))
      else { clearTimeout(worker.timer); await this.closeProcess(worker, 'close account') }
      if (codexExecControl(worker.session)) await this.closeProcess(worker, 'close account')
      this.workers.delete(worker.task.id)
    }
  }
  beginShutdown(): void {
    this.stopped = true
    for (const worker of this.workers.values()) codexExecControl(worker.session)?.shutdown()
  }
  async close(): Promise<void> {
    this.beginShutdown()
    for (const worker of this.workers.values()) {
      worker.cancelled = true; clearTimeout(worker.timer)
      await this.closeProcess(worker, 'app quit').catch(e => log.error('orchestra', `shutdown close ${worker.task.id}: ${String(e)}`))
    }
    await Promise.all([...this.workers.values()].map(w => w.work))
    await this.bridge.close()
  }
  async closeForCleanup(): Promise<void> {
    if ([...this.workers.values()].some(w => w.busy)) throw new Error(t('ai:cleanupTasks'))
    for (const worker of this.workers.values()) { clearTimeout(worker.timer); await this.closeProcess(worker, 'cleanup') }
    this.workers.clear()
  }
}
