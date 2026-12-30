import { t } from '../../shared/i18n'
import { ClaudeRemoteControl } from './claudeRemoteControl'
import { remoteControlAutoEnable } from '../../shared/remoteControl'
import { ClaudeMods } from './claudeMods'
import { claudeComposerOptions, unsupportedComposerCall } from './claudeComposer'
import { claudeContent } from '../attachments'
import { interruptedLabel } from '../transcript/interrupted'
import { localCommandReplyId, localCommandText, startsLocalCommandOutput, userLocalCommandText } from '../transcript/local-command'
import { claudeActivityDiffs, claudeFileTools, claudeResultFields, claudeToolOutput } from '../progress/activityDiffs'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { claudeMcpArgs } from './mcpArgs'
import { stripVTControlCharacters } from 'node:util'
import { chatPermissionModes, readPermissions, unsupportedChatModes } from '../accounts/permissions'
import { saveClaudeModel } from '../accounts/claudeModel'
import { turnTiming } from './timing'
import { errMsg, log, logOp } from '../log'
import { claudeSubagentEnd, claudeSubagentStart, claudeTaskState, isClaudeSubagentTool, subagentDuration, type ClaudeSubagent } from './subagent'
import { aiError, command, EventQueue, killChild, lines, onChildShutdown, spawnCli, visibleLogin, write, type SpawnCli } from './process'
import { claudeCommands } from '../commands'
import { parseClaudeStatus } from '../accounts/loginInfo'
import type { ActiveInputSession, ProgramSettings, ProgramSettingsSession, LoginStatus, LoginInfo, ModelInfo, SlashCommand } from '../../shared/ipc-types'
import { claudeModelInfo, unionEfforts } from './modelInfo'
import { cancelPermissionRequest } from '../permission'
import { claudeActivity, claudeActivityResult, claudeQuestionResult, claudeQuestions, claudeRecordTextId, claudeTextId, claudeThinking, claudeThinkingId, contextUsage, elicitationCard, officialFields, type SubagentState } from './types'
import type { Account, Adapter, AiErrorCode, TranscriptActivity, LeadInput, OpenOptions, PermissionHandler, PermissionRequest, ProviderCheck, Session, Usage, UsageBlock } from './types'

/** initialize `account`: logged out (empty CLAUDE_CONFIG_DIR, observed) gives { tokenSource: 'none', apiProvider } and no email. */
export function initializeLogin(account: any): 'ok' | 'logged_out' {
  return !account || (account.tokenSource === 'none' && !claudeApiKey(account)) ? 'logged_out' : 'ok'
}
const claudeApiKey = (account: any): boolean => typeof account?.apiKeySource === 'string' && !!account.apiKeySource && account.apiKeySource !== 'none'
/** 구독 한도가 없는 로그인(API 키, Bedrock·Vertex 등). 공식 AccountInfo 값만 본다 */
export function claudeWithoutPlan(account: any): boolean {
  return claudeApiKey(account) || (typeof account?.apiProvider === 'string' && account.apiProvider !== 'firstParty')
}
/** 오류로 끝난 턴이 한도에 막힌 것인지. 공식 SDKAssistantMessageError와 SDKRateLimitInfo만 보고, 잠깐 몰린 경우(rejected 없음)는 막힘이 아니다 */
/** 공식 SDKAssistantMessageError 값 */
export function claudeErrorCode(error: unknown): AiErrorCode {
  return error === 'authentication_failed' ? 'not_logged_in' : error === 'rate_limit' ? 'limit' : error === 'model_not_found' ? 'model' : 'process'
}

export function claudeBlock(error: unknown, limit: any): UsageBlock | undefined {
  if (error === 'billing_error') return { reason: t('ai:billing') }
  if (error === 'account_on_hold') return { reason: t('ai:suspended') }
  if (error !== 'rate_limit' || limit?.status !== 'rejected') return
  return { reason: t('ai:usageLimit'), ...(typeof limit.resetsAt === 'number' ? { resetsAt: limit.resetsAt } : {}) }
}

export function claudeSettings(value: any): ProgramSettings {
  const applied = value.applied ?? {}, effective = value.effective ?? {}
  return { model: ('model' in applied ? applied.model : effective.model) ?? 'default', effort: ('effort' in applied ? applied.effort : effective.effortLevel) ?? 'default' }
}


export class ClaudeFollowupTurnEnded extends Error {}

type ClaudeBackgroundSession = Session & {
  backgroundActive(): boolean
  taskActivity(): { subagents: number; background: number; waiting: boolean }
}
type ClaudeInputSettled = Extract<import('./types').AiEvent, { t: 'inputSettled' }>
type ClaudeInputSession = Session & { onInputSettled(handler: (event: ClaudeInputSettled) => void): void }
export const onClaudeInputSettled = (session: Session, handler: (event: ClaudeInputSettled) => void): void =>
  (session as Partial<ClaudeInputSession>).onInputSettled?.(handler)
export const claudeBackgroundActive = (session?: Session): boolean | undefined =>
  (session as Partial<ClaudeBackgroundSession> | undefined)?.backgroundActive?.()
export const claudeTaskActivity = (session?: Session) =>
  (session as Partial<ClaudeBackgroundSession> | undefined)?.taskActivity?.()
export const onClaudeBackgroundChanged = (session: Session, handler: () => void): void =>
  session.onBackgroundChanged?.(handler)

/** 같은 계정(번호+설정 폴더)마다 따로 기억한다 */
const accountKey = (acc: Account) => `${acc.id}:${acc.home}`

export function claudeUsageResetAt(usage: Usage | null | undefined): number | undefined {
  let resetsAt: number | undefined
  for (const window of usage?.windows ?? []) {
    if (window.percent >= 100 && window.resetsAt !== undefined && (resetsAt === undefined || window.resetsAt > resetsAt)) {
      resetsAt = window.resetsAt
    }
  }
  return resetsAt
}

export class ClaudeAdapter implements Adapter {
  readonly provider = 'claude' as const
  /** mod 상태가 바뀌면 세션 번호로 알린다(ipc에서 화면으로 전달) */
  onModsChanged?: (sessionId: string) => void
  readonly pluginSessions = new Set<{ account: Account; cwd: string; session: Session; mods: ClaudeMods; reloadFailed?: () => void }>()
  private usage = new Map<string, Usage>()
  private probes = new Map<string, Promise<Usage>>()
  /** 시작 정보로 본 계정별 '구독 한도 없는 로그인' 여부 */
  private withoutPlan = new Map<string, boolean>()
  private planReads = new Map<string, Promise<Usage | undefined>>()
  constructor(private spawnFn: SpawnCli = spawnCli, private userData?: string) {}
  private installed?: Promise<{ installed: boolean; version?: string }>
  private running = new Map<string, Promise<ProviderCheck>>()
  check(acc: Account): Promise<ProviderCheck> {
    const run = this.runCheck(acc).finally(() => { if (this.running.get(acc.id) === run) this.running.delete(acc.id) })
    this.running.set(acc.id, run)
    return run
  }
  private async runCheck(acc: Account): Promise<ProviderCheck> {
    const child = this.spawnFn('claude', ['-p', '--input-format=stream-json', '--output-format=stream-json', '--verbose'], acc)
    let installed: { installed: boolean; version?: string } = { installed: false }
    // 같은 프로세스에 공식 제어 요청을 여러 번 보낸다. 답은 request_id로 나눠 받는다.
    const waiting = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>()
    let ended: Error | undefined
    const endAll = (e: Error) => { ended ??= e; for (const w of waiting.values()) w.reject(e); waiting.clear() }
    child.once('error', endAll)
    child.once('exit', code => endAll(new Error(`Claude process exited (${code})`)))
    lines(child, m => {
      if (m.type !== 'control_response') return
      const w = waiting.get(m.response?.request_id)
      if (!w) return
      waiting.delete(m.response.request_id)
      m.response.subtype === 'error' ? w.reject(new Error(m.response.error)) : w.resolve(m.response.response ?? {})
    })
    const ask = (request: Record<string, unknown>, ms: number, timeoutMessage: string) => new Promise<any>((resolve, reject) => {
      if (ended) return reject(ended)
      const id = crypto.randomUUID()
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error(timeoutMessage)) }, ms)
      waiting.set(id, { resolve: v => { clearTimeout(timer); resolve(v) }, reject: e => { clearTimeout(timer); reject(e) } })
      write(child, { type: 'control_request', request_id: id, request })
    })
    try {
      const info = await ask({ subtype: 'initialize' }, 120000, t('ai:claudeStartup'))
      installed = { installed: true, version: info.claude_code_version ? `${info.claude_code_version} (Claude Code)` : undefined }
      this.installed = Promise.resolve(installed)
      const modelInfo = claudeModelInfo(info.models)
      log.info('claude', `model list from initialize: ${modelInfo.length} (overflow ${modelInfo.filter(m => m.overflow).length})`)
      const status = initializeLogin(info.account)
      this.withoutPlan.set(acc.id, claudeWithoutPlan(info.account))
      log.info('claude', `check: login ${status} from initialize`)
      if (status === 'ok') await this.readPlanUsage(acc, ask)
      if (!modelInfo.length) return { ...installed, login: status, ...(status === 'ok' ? { efforts: ['default'] } : {}) }
      this.modelInfo.set(accountKey(acc), Promise.resolve(modelInfo))
      this.efforts.set(accountKey(acc), Promise.resolve(unionEfforts(modelInfo)))
      return { ...installed, login: status, ...(status === 'ok' ? { models: modelInfo.map(m => m.value), modelInfo, efforts: unionEfforts(modelInfo) } : {}) }
    } catch (e) {
      log.warn('claude', `check: ${String(e)}`)
      // 프로그램이 없으면 설치 안 됨. 시작 정보를 못 받았을 때만(느림·오류) 공식 상태 명령으로 로그인을 확인한다. 정상 경로는 실행 1번.
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return { installed: false, login: 'logged_out' }
      const status = await this.loginStatus(acc)
      installed = { installed: !!child.pid || status !== 'logged_out' }
      return { ...installed, login: status }
    } finally { await killChild(child) }
  }
  /** 공식 get_usage(시험용)로 메시지 없이 요금제 사용량을 읽는다. 없어지거나 형식이 바뀌면 기록만 남기고 넘어간다(메시지로 읽는 예전 방법이 대신한다). */
  private async readPlanUsage(acc: Account, ask: (request: Record<string, unknown>, ms: number, timeoutMessage: string) => Promise<any>): Promise<Usage | undefined> {
    const started = Date.now()
    try {
      const answer = await ask({ subtype: 'get_usage', skip_behaviors: true }, 5000, 'get_usage timeout')
      const limits = answer?.rate_limits && typeof answer.rate_limits === 'object' ? answer.rate_limits : {}
      const windows = Object.entries(limits).flatMap(([label, w]: [string, any]) => w && typeof w.utilization === 'number' && Number.isFinite(w.utilization)
        ? [{ label, key: label, percent: w.utilization, ...(typeof w.resets_at === 'string' && Number.isFinite(Date.parse(w.resets_at)) ? { resetsAt: Date.parse(w.resets_at) / 1000 } : {}) }] : [])
      // 한도 없음: 구독이 아닌 로그인, 또는 구독이지만 5시간·7일 창이 모두 빈 계정(사용한 만큼 내는 Enterprise 등). rate_limits가 null이면 못 읽은 것이라 모름
      const planWindow = windows.some(w => w.key !== 'extra_usage')
      const unlimited = answer?.rate_limits_available === false ? this.withoutPlan.get(acc.id) === true
        : answer?.rate_limits_available === true && !!answer.rate_limits && !planWindow
      if (!planWindow) log.info('claude', `get_usage: no plan windows available=${answer?.rate_limits_available} withoutPlan=${this.withoutPlan.get(acc.id)} fields=${answer?.rate_limits ? Object.entries(limits).map(([k, v]) => `${k}:${v ? 'set' : 'empty'}`).join(',') : 'null'} unlimited=${unlimited} ${Date.now() - started}ms`)
      if (unlimited) {
        const usage: Usage = { windows: [], unlimited: true, ...(typeof answer.subscription_type === 'string' ? { plan: answer.subscription_type } : {}), checkedAt: Date.now() }
        this.usage.set(acc.id, usage)
        return usage
      }
      if (!windows.length) { if (this.usage.get(acc.id)?.unlimited) this.usage.delete(acc.id); return }
      const usage: Usage = { windows, ...(typeof answer.subscription_type === 'string' ? { plan: answer.subscription_type } : {}), checkedAt: Date.now() }
      this.usage.set(acc.id, usage)
      log.info('claude', `get_usage: ${windows.length} windows ${Date.now() - started}ms`)
      return usage
    } catch (e) { log.warn('claude', `get_usage unavailable: ${String(e)} ${Date.now() - started}ms`) }
  }
  /** 사용량이 바뀌었다는 신호(rate_limit_event)에 공식 get_usage를 다시 읽는다. 읽는 중이면 그 읽기를 같이 쓴다(잦은 신호를 한 번으로 합침) */
  private refreshPlanUsage(acc: Account, ask: (request: Record<string, unknown>, ms: number, timeoutMessage: string) => Promise<any>): Promise<Usage | undefined> {
    const known = this.planReads.get(acc.id)
    if (known) return known
    const read = this.readPlanUsage(acc, ask).finally(() => { if (this.planReads.get(acc.id) === read) this.planReads.delete(acc.id) })
    this.planReads.set(acc.id, read)
    return read
  }
  checkInstalled() { return this.installed ??= this.probeInstalled() }
  private async probeInstalled() {
    try { return { installed: true, version: await command(this.spawnFn, 'claude', ['--version']) } }
    catch { return { installed: false } }
  }
  async login(acc: Account): Promise<void> { await visibleLogin(acc) }
  async loginStatus(acc: Account): Promise<LoginStatus> {
    for (let attempt = 1; ; attempt++) {
      let output: string
      try { output = await command(this.spawnFn, 'claude', ['auth', 'status'], acc) }
      catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return 'logged_out'
        output = errMsg(error)
        if (parseClaudeStatus(output).loggedIn === false) return 'logged_out'
        log.warn('claude', `login status attempt ${attempt} failed`)
        if (attempt < 2) continue
        return 'unknown'
      }
      const { loggedIn } = parseClaudeStatus(output)
      if (loggedIn !== null) return loggedIn ? 'ok' : 'logged_out'
      log.warn('claude', 'login status missing loggedIn')
      return 'unknown'
    }
  }
  async loginInfo(acc: Account): Promise<LoginInfo> {
    try { return parseClaudeStatus(await command(this.spawnFn, 'claude', ['auth', 'status', '--json'], acc)) }
    catch (e) { return parseClaudeStatus(e instanceof Error ? e.message : String(e)) }
  }
  async logout(acc: Account): Promise<void> { await command(this.spawnFn, 'claude', ['auth', 'logout'], acc) }
  /** 세션이 열릴 때 받은 명령 목록을 알린다(계정+폴더) */
  onCommands: (acc: Account, cwd: string, list: SlashCommand[]) => void = () => undefined
  /** 대화 전(초안)용: 프롬프트 없이 시작 정보만 받고 닫는다(사용량 없음) */
  async listCommands(acc: Account, cwd: string): Promise<SlashCommand[]> {
    const child = this.spawnFn('claude', ['-p', '--input-format=stream-json', '--output-format=stream-json', '--verbose'], acc, cwd)
    const id = crypto.randomUUID()
    try {
      return await new Promise<SlashCommand[]>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(t('ai:claudeCommands'))), 30000)
        child.once('exit', code => { clearTimeout(timer); reject(new Error(`Claude process exited (${code})`)) })
        lines(child, m => { if (m.type === 'control_response' && m.response?.request_id === id) { clearTimeout(timer); resolve(claudeCommands(m.response.response ?? {})) } })
        write(child, { type: 'control_request', request_id: id, request: { subtype: 'initialize' } })
      })
    } finally { await killChild(child) }
  }
  /** 계정마다 시작 정보(initialize)의 모델 목록. 못 읽은 결과는 기억하지 않는다 */
  private modelInfo = new Map<string, Promise<ModelInfo[]>>()
  /** From the initialize answer of check(); runs check once when nothing was read yet. */
  async listModelInfo(acc: Account): Promise<ModelInfo[]> {
    const info = await (this.modelInfo.get(accountKey(acc)) ?? this.check(acc).then(r => r.modelInfo ?? []))
    if (!info.length) throw new Error(t('ai:claudeModels'))
    return info
  }
  async listModels(acc: Account): Promise<string[]> { return (await this.listModelInfo(acc)).map(m => m.value) }
  /** 계정마다 생각 깊이(시작 정보의 모델 값). 시작 정보가 없으면 설치된 CLI 도움말(계정과 무관, 실패는 기억하지 않음) */
  private efforts = new Map<string, Promise<string[]>>()
  private helpEfforts?: Promise<string[]>
  async listEfforts(acc?: Account): Promise<string[]> {
    const known = acc && this.efforts.get(accountKey(acc))
    if (known) return known
    const help = this.helpEfforts ??= command(this.spawnFn, 'claude', ['--help']).then(help => {
      const index = help.search(/--effort\b/)
      const line = index < 0 ? undefined : help.slice(index).split(/\n(?=\s*--)/)[0]
      if (!line) { log.info('claude', t('ai:effortDefault')); return ['default'] }
      const values = ['low', 'medium', 'high', 'xhigh', 'max'].filter(value => new RegExp(`\\b${value}\\b`).test(line))
      return ['default', ...values]
    })
    help.catch(e => { log.warn('claude', `efforts from --help: ${String(e)} (not kept)`); if (this.helpEfforts === help) this.helpEfforts = undefined })
    return help.catch(() => ['default'])
  }
  async readUsage(acc: Account): Promise<Usage> {
    // 시작 확인이 get_usage로 읽는 중이면 그 결과를 쓴다(Claude를 하나 더 띄우지 않는다)
    await this.running.get(acc.id)?.catch(() => undefined)
    const cached = this.usage.get(acc.id)
    const now = Date.now()
    const resetsAt = claudeUsageResetAt(cached)
    if (cached && resetsAt !== undefined && resetsAt * 1000 > now) {
      log.info('claude', `usage probe skipped: account=${acc.id} resetsAt=${resetsAt}`)
      return cached
    }
    if (resetsAt === undefined && cached && now - cached.checkedAt < 60000) return cached
    const pending = this.probes.get(acc.id)
    if (pending) return pending
    if (resetsAt !== undefined) log.info('claude', `usage probe resumed: account=${acc.id} resetsAt=${resetsAt}`)
    const probe = (async () => {
      // 로그인 방식을 아직 모르거나 한도 없는 계정이면 메시지 없이 공식 get_usage부터 읽는다(한도 없는 계정은 메시지마다 요금이 든다)
      if (cached?.unlimited || !this.withoutPlan.has(acc.id)) {
        await this.check(acc)
        const read = this.usage.get(acc.id)
        if (read && read !== cached) return read
      }
      if (this.withoutPlan.get(acc.id) || this.usage.get(acc.id)?.unlimited) throw new Error(t('ai:usageFailed'))
      const session = await this.open({ acc, cwd: acc.home, role: 'worker', instructions: '' })
      const timer = setTimeout(() => { void session.close() }, 60000)
      try {
        for await (const event of session.send('Reply with just: ok')) if (event.t === 'error') throw new Error(event.message)
        await this.planReads.get(acc.id)
        const result = this.usage.get(acc.id)
        if (!result?.windows.length || result === cached) throw new Error(t('ai:usageFailed'))
        return result
      } finally { clearTimeout(timer); await session.close() }
    })()
    this.probes.set(acc.id, probe)
    try { return await probe } finally { this.probes.delete(acc.id) }
  }
  async open(opts: OpenOptions): Promise<Session> {
    const args = ['-p', '--input-format=stream-json', '--output-format=stream-json', '--verbose',
      '--permission-prompts', 'host', '--permission-prompt-tool', 'stdio', '--include-partial-messages',
      // 보낸 사용자 메시지를 같은 uuid로 돌려받아(isReplay) 그 공식 ID로 화면에 그린다
      '--replay-user-messages',
      // 생각 내용을 요약으로 받아 '생각 중' 줄에 보인다(없으면 생각 글이 비어 온다)
      '--thinking-display', 'summarized']
    if (opts.effort && opts.effort !== 'default') {
      args.push('--effort', opts.effort)
    }
    if (opts.role === 'lead') args.push('--prompt-suggestions', 'true')
    if (opts.suggestionOnly) args.push('--safe-mode', '--strict-mcp-config', '--disable-slash-commands')
    if (opts.reviewOnly) args.push('--tools', '', '--disallowedTools', 'mcp__*', '--no-session-persistence')
    const initialSessionId = opts.resumeId ?? crypto.randomUUID()
    if (opts.resumeId) args.push('--resume', opts.resumeId)
    else args.push('--session-id', initialSessionId)
    if (!opts.resumeId && opts.title) {
      const help = await command(this.spawnFn, 'claude', ['--help']).catch(error => {
        log.warn('claude', `session name option: ${String(error)}`)
        return ''
      })
      if (/^\s*(?:-n,\s*)?--name\s/m.test(help)) args.push('--name', opts.title)
    }
    if (opts.model && opts.model !== 'default') args.push('--model', opts.model)
    if (opts.instructionsFile) args.push('--append-system-prompt-file', opts.instructionsFile)
    else if (opts.instructions) args.push('--append-system-prompt', opts.instructions)
    // 한울 팀 도구는 플러그인 폴더로 준다(--mcp-config 는 모든 MCP 서버 연결을 기다려 첫 답이 30초 늦어진다)
    const userData = this.userData ?? tmpdir()
    args.push(...claudeMcpArgs(opts.mcpServers, userData))
    // 공식 SDK의 enableFileCheckpointing과 같은 방법: 파일을 고치기 전에 백업해 두어 rewind_files로 되돌릴 수 있게 한다
    const child = this.spawnFn('claude', args, opts.acc, opts.cwd, { CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: 'true' })
    // 총괄 세션: 시작 정보(명령·스킬 목록)를 프롬프트 없이 받아 '/' 목록에 쓴다
    const initId = opts.role === 'lead' ? crypto.randomUUID() : undefined
    if (initId) write(child, { type: 'control_request', request_id: initId, request: { subtype: 'initialize', hooks: { UserPromptSubmit: [{ hookCallbackIds: ['hanul-note'] }] } } })
    const promptNotes = new Map<string, { prompt: string; note?: string; leadNote?: LeadInput['leadNote'] }>()
    let queue: EventQueue | undefined
    let turnStartedAt = 0
    let reportsCommandLifecycle = false
    const queuedCommands = new Set<string>()
    const unacknowledgedSends = new Set<string>()
    const taggedUserSends = new Set<string>()
    type UserInput = Extract<import('./types').AiEvent, { t: 'user' }>
    type Outcome = 'cancelled' | 'started' | 'settled'
    const pendingUsers = new Map<string, UserInput & { queued?: boolean; finishCancel?: (outcome: Outcome) => void }>()
    let canTakeBack = false
    let canSendNow = false
    let sendingNow = false
    let pendingChanged = () => undefined as void
    const startedUsers = new Set<string>()
    let inputSettled: ((event: ClaudeInputSettled) => void) | undefined
    const settleInputs = (ids: string[], signal: string) => {
      if (!ids.length) return
      for (const id of ids) {
        pendingUsers.get(id)?.finishCancel?.(signal === 'cancelled' || signal === 'interrupt cancelled' ? 'cancelled' : signal === 'completed' ? 'started' : 'settled')
        promptNotes.delete(id)
        pendingUsers.delete(id); unacknowledgedSends.delete(id); queuedCommands.delete(id); taggedUserSends.delete(id)
      }
      log.info('claude', `input settled (${signal}): ${ids.join(', ')}`)
      const event = { t: 'inputSettled', ids } as const
      if (queue) queue.push(event)
      else inputSettled?.(event)
    }
    // 공식 작업 목록을 매번 교체한다. 이 신호가 없는 CLI에서는 서브에이전트 상태를 쓴다.
    const backgroundTasks = new Map<string, string | null>()
    const movingToBackground = new Set<string>()
    let hasBackgroundSnapshot = false
    let heldText: string | undefined
    const backgroundActive = () => hasBackgroundSnapshot ? backgroundTasks.size > 0 : [...subagents.values()].some(sub => sub.background && !sub.ambient && sub.state === 'started')
    const backgroundIds = () => [...backgroundTasks].filter(([, description]) => description !== null).map(([id]) => id)
    let outputUnsupported = false
    const taskActivity = () => {
      const agents = new Set<string>()
      const backgroundTexts: string[] = []
      for (const [id, description] of backgroundTasks) {
        if (description === null) agents.add(id)
        else backgroundTexts.push(description)
      }
      for (const sub of subagents.values()) {
        if (sub.taskId && !sub.ambient && sub.state === 'started' &&
          (!sub.background || !hasBackgroundSnapshot || movingToBackground.has(sub.taskId))) agents.add(sub.taskId)
      }
      return { subagents: agents.size, background: backgroundTexts.length, backgroundTexts, waiting: heldText !== undefined }
    }
    const holdForBackground = () => opts.role === 'worker' && backgroundActive()
    const finishTurn = (signal: string, error?: string) => {
      if (!queue) return
      if (error) log.error('claude', `turn error (${signal}) after ${Date.now() - turnStartedAt}ms: ${error}`)
      else log.info('claude', `turn complete (${signal}) in ${Date.now() - turnStartedAt}ms`)
      queue.end()
      localReplayReplies.clear()
      startedUsers.clear()
      for (const id of promptNotes.keys()) {
        if (!queuedCommands.has(id) && !unacknowledgedSends.has(id)) promptNotes.delete(id)
      }
      queue = undefined; heldText = undefined
      if (sendingNow) {
        sendingNow = false
        pendingChanged()
      }
    }
    // 도구 호출 ID별 서브에이전트. 백그라운드면 tool_result가 아니라 공식 task_notification에서 끝난다
    const subagents = new Map<string, ClaudeSubagent & { ambient?: boolean }>()
    const publishSubagentActivity = (id: string, sub: ClaudeSubagent) => {
      const activity = activities.get(id)
      if (!activity || !sub.taskId) return
      activity.taskId = sub.taskId
      const status = sub.state === 'started' ? activity.status ?? 'running' : sub.state
      queue?.push({ t: 'activity', id, activity: { ...activity, status, ...(sub.state !== 'started' && sub.durationMs !== undefined ? { durationMs: sub.durationMs } : {}) } })
    }
    let subagentsChanged = () => {}
    let backgroundChanged = () => {}
    const moveSubagent = (id: string, sub: ClaudeSubagent, state: SubagentState) => {
      if (sub.state === state) return
      sub.state = state
      queue?.push({ t: 'subagent', id, name: sub.name, state })
      log.info('claude', `subagent ${state} task=${sub.taskId} active=${!!queue}`)
      if (sub.background) subagentsChanged()
      else backgroundChanged()
    }
    let unsolicited: ((events: AsyncIterable<import('./types').AiEvent>) => void) | undefined
    let noticeHandler: ((event: Extract<import('./types').AiEvent, { t: 'notice' }>) => void) | undefined
    let startupMcpNotice: Extract<import('./types').AiEvent, { t: 'notice' }> | undefined
    let initialized = false
    let timing: ReturnType<typeof turnTiming.getStore>
    let handler: PermissionHandler = async () => 'deny'
    // 대화별 권한 모드: 시작값은 AI 설정 파일의 기본값(모르면 default). 바꾸면 이 프로세스에만 적용하고 설정 파일은 건드리지 않는다
    let permissionMode = (() => { try { const start = readPermissions(opts.acc).mode; return chatPermissionModes.claude.includes(start) ? start : 'default' } catch { return 'default' } })()
    const hiddenModes = new Set<string>()
    const permissionState = () => ({ mode: permissionMode, modes: chatPermissionModes.claude.filter(m => !hiddenModes.has(m)) })
    let suggest: ((value: string) => void) | undefined
    // 이번 턴의 공식 오류 코드와 마지막 한도 상태(막힘 판단용)
    let turnError: string | undefined, rateLimit: any
    let suggestionExpected = false
    let text = ''
    const localReplayReplies = new Map<string, string>()
    const flushLocalReplayReplies = () => {
      // The CLI can replay command output before acknowledging the input.
      for (const [id, output] of localReplayReplies) {
        text += (text ? '\n' : '') + output
        queue?.push({ t: 'reply', id, text: output })
      }
      localReplayReplies.clear()
    }
    const streamBlocks = new Map<number | undefined, { ordinal: number; streamed: boolean }>()
    const finalizedText = new Map<string, number>()
    const finalizedThinking = new Map<string, number>()
    type ThinkingBlock = { id: string; text: string; startedAt: number; stoppedAt?: number }
    const thinkingBlocks = new Map<number, ThinkingBlock>()
    const activities = new Map<string, TranscriptActivity>()
    const resetBlocks = () => {
      streamBlocks.clear(); finalizedText.clear(); finalizedThinking.clear(); thinkingBlocks.clear(); activities.clear()
    }
    const stopThinking = (block: ThinkingBlock) => {
      if (block.stoppedAt !== undefined) return
      block.stoppedAt = Date.now()
      queue?.push({ t: 'activity', id: block.id, activity: { type: 'thinking', name: 'thinking', status: 'completed',
        durationMs: block.stoppedAt - block.startedAt, thinking: block.text } })
    }
    // 지금 조각으로 받는 답의 공식 message.id(stream_event message_start)
    let streamingId: string | undefined
    let dead = false
    let markReady: () => void = () => undefined, failReady: (e: Error) => void = () => undefined
    const ready = new Promise<void>((resolve, reject) => { markReady = resolve; failReady = reject })
    ready.catch(() => undefined)
    // 총괄만 시작 응답을 기다린다(일 맡은 세션은 바로 준비됨)
    if (!initId) markReady()
    /** 공식 SDK 사용자 메시지: uuid를 한울이 정해 보내면 CLI가 같은 uuid로 돌려주고(isReplay) 세션 기록에도 그 uuid로 남는다 */
    const writeUser = (prompt: string, input: LeadInput = {}) => {
      const { images, userMessageId, synthetic } = input
      const uuid = userMessageId ?? crypto.randomUUID()
      if (opts.role === 'lead' && (input.leadNote || input.note)) {
        promptNotes.set(uuid, { prompt, note: input.note, leadNote: input.leadNote })
      }
      if (!synthetic && startsLocalCommandOutput(prompt)) taggedUserSends.add(uuid)
      if (!synthetic) pendingUsers.set(uuid, { t: 'user', id: uuid, text: prompt, ...(images?.length ? { images: images.map(image => image.path) } : {}) })
      // 워커 결과: 공식 SDK의 사용자 아닌 입력(isSynthetic + client_composed, origin 생략). CLI는 되돌려 주지 않으므로 같은 uuid로 화면에 직접 넘긴다
      write(child, { type: 'user', uuid, parent_tool_use_id: null, message: { role: 'user', content: claudeContent(prompt, images) }, ...(synthetic ? { isSynthetic: true, client_composed: true } : {}) })
      if (reportsCommandLifecycle || !queue) unacknowledgedSends.add(uuid)
      if (synthetic) queue?.push({ t: 'user', id: uuid, text: prompt })
      log.info('claude', `sent ${synthetic ? 'synthetic worker' : 'user'} message ${uuid}`)
    }
    const submitPrompt = async (requestId: string, request: { callback_id: string; input?: { prompt: string } }) => {
      const started = Date.now()
      log.info('claude', 'note hook start')
      let note: string | undefined
      let confirm: (() => void) | undefined
      if (request.callback_id === 'hanul-note') {
        // CLI는 여러 대기 글을 한 번에 시작할 수 있다. 훅에 UUID가 없어 공식 started 순서로 첫 입력을 찾는다.
        const id = reportsCommandLifecycle
          ? [...startedUsers].find(uuid => promptNotes.has(uuid))
          : [...promptNotes].find(([, item]) => item.prompt === request.input?.prompt || !request.input)?.[0]
        const input = id === undefined ? undefined : promptNotes.get(id)
        if (id !== undefined && input) {
          promptNotes.delete(id)
          note = input.leadNote ? await input.leadNote(delivered => { confirm = delivered }) : input.note
        }
      } else log.warn('claude', `unknown hook callback ${request.callback_id}`)
      const response = note ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: note } } : {}
      const message = { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } }
      child.stdin.write(JSON.stringify(message) + '\n', error => {
        if (error) { log.error('claude', `note hook write: ${error.message}`); return }
        if (note) confirm?.()
        log.info('claude', `note hook complete ${Date.now() - started}ms`)
      })
    }
    const pending = new Map<string, { resolve: (value: any) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> }>()
    const control = async (request: Record<string, unknown>, ms = 10000): Promise<any> => {
      await ready
      if (dead) throw new Error('Claude process exited')
      const id = crypto.randomUUID()
      return new Promise((resolve, reject) => {
        const timer = request.subtype === 'interrupt' || request.subtype === 'cancel_async_message' ? undefined
          : setTimeout(() => { pending.delete(id); reject(new Error(`Claude ${request.subtype} timed out`)) }, ms)
        pending.set(id, { resolve, reject, timer })
        write(child, { type: 'control_request', request_id: id, request })
      })
    }
    let remoteChanged = () => undefined as void
    const remoteLog = () => `remote_control session=${session.sessionId} pid=${child.pid ?? '-'}`
    let lastRemoteStatus: string = 'disconnected'
    const remote = new ClaudeRemoteControl(control, () => {
      if (remote.state.status !== lastRemoteStatus) {
        log.info('claude', `${remoteLog()} status=${lastRemoteStatus}->${remote.state.status}`)
        lastRemoteStatus = remote.state.status
      }
      remoteChanged()
    }, text => noticeHandler?.({ t: 'notice', kind: remote.state.status === 'connected' ? 'remote-control/active' : 'remote-control', label: text, text: '' }))
    const mods = new ClaudeMods(control, () => this.onModsChanged?.(session.sessionId))
    let composerOptions: import('../../shared/ipc-types').ClaudeComposerOptions = {}
    let composerSupported = true
    let stoppingTasks: Promise<void> | undefined
    const stopTasks = async (reason: string) => {
      const started = performance.now()
      const ids = [...backgroundTasks.keys()]
      log.info('claude', `process close pid=${child.pid} role=${opts.role} reason=${reason} tasks=${ids.length}`)
      const results = await Promise.allSettled(ids.map(task_id => control({ subtype: 'stop_task', task_id })))
      let stopped = 0
      for (const result of results) {
        if (result.status === 'fulfilled') stopped++
        else log.error('claude', `stop_task pid=${child.pid}: ${String(result.reason)}`)
      }
      log.info('claude', `background stop pid=${child.pid} stopped=${stopped}/${ids.length} duration=${Math.round(performance.now() - started)}ms`)
    }
    onChildShutdown(child, async () => {
      if (backgroundTasks.size) stoppingTasks ??= stopTasks('app quit')
      await stoppingTasks
      if (!dead) child.stdin.end()
    })
    const session: ClaudeBackgroundSession & ClaudeInputSession & ProgramSettingsSession & ActiveInputSession = {
      remoteControl: remote,
      // 진단 로그용: 만들 때는 pid가 아직 없을 수 있어 읽을 때 가져온다
      get pid() { return child.pid },
      onRemoteControl(h) { remoteChanged = h },
      async claudeOptions(outputStyle) {
        const started = Date.now()
        log.info('claude', 'composer options start')
        await ready
        if (!composerSupported) return { agents: composerOptions.agents }
        try {
          if (outputStyle !== undefined) {
            if (!composerOptions.outputStyles?.includes(outputStyle)) throw new Error(t('ai:outputStyle'))
            await control({ subtype: 'update_settings', source: 'localSettings', settings: { outputStyle } })
          }
          if (composerOptions.outputStyles) {
            const settings = await control({ subtype: 'get_settings' })
            if (typeof settings.effective?.outputStyle === 'string') composerOptions = { ...composerOptions, outputStyle: settings.effective.outputStyle }
          }
          log.info('claude', 'composer options done duration=' + (Date.now() - started) + 'ms')
          return composerOptions
        } catch (e) {
          if (unsupportedComposerCall(e)) {
            composerSupported = false
            log.warn('claude', 'composer options unsupported duration=' + (Date.now() - started) + 'ms: ' + String(e))
            return { agents: composerOptions.agents }
          }
          log.error('claude', 'composer options error duration=' + (Date.now() - started) + 'ms: ' + String(e))
          throw e
        }
      },
      mcpRequest: request => control(request),
      /** 공식 Query.rewindFiles와 같은 제어 요청(rewind_files). dryRun은 바꾸지 않고 바뀔 파일만 알려 준다 */
      async rewindFiles(userMessageId, dryRun) {
        const started = Date.now()
        log.info('claude', `rewind_files ${userMessageId} dryRun=${dryRun} start`)
        try {
          const r = await control({ subtype: 'rewind_files', user_message_id: userMessageId, dry_run: dryRun }, 60000)
          log.info('claude', `rewind_files ${userMessageId} done canRewind=${r?.canRewind} files=${r?.filesChanged?.length ?? 0} ${Date.now() - started}ms`)
          return {
            canRewind: r?.canRewind === true, ...(typeof r?.error === 'string' ? { error: r.error } : {}),
            ...(Array.isArray(r?.filesChanged) ? { filesChanged: r.filesChanged.filter((f: unknown) => typeof f === 'string') } : {}),
            ...(typeof r?.insertions === 'number' ? { insertions: r.insertions } : {}), ...(typeof r?.deletions === 'number' ? { deletions: r.deletions } : {}),
            ...(typeof r?.skippedLinks === 'number' ? { skippedLinks: r.skippedLinks } : {})
          }
        } catch (e) { log.error('claude', `rewind_files ${userMessageId} error ${Date.now() - started}ms: ${String(e)}`); throw e }
      },
      async readContext() {
        const started = Date.now()
        log.info('claude', 'getContextUsage summary start')
        try {
          const report = await control({ subtype: 'get_context_usage', detail: 'summary' })
          const context = contextUsage(report?.totalTokens, report?.rawMaxTokens)
          if (context && typeof report.maxTokens === 'number' && typeof report.percentage === 'number' && Array.isArray(report.categories) && report.categories.every((c: any) => typeof c.name === 'string' && typeof c.tokens === 'number')) {
            context.breakdown = { totalTokens: report.totalTokens, maxTokens: report.maxTokens, percentage: report.percentage, categories: report.categories.map((c: any) => ({ name: c.name, tokens: c.tokens })) }
          } else {
            log.warn('claude', `getContextUsage summary unavailable ${Date.now() - started}ms`)
          }
          log.info('claude', `getContextUsage summary done ${Date.now() - started}ms`)
          return context
        } catch (error) {
          log.warn('claude', `getContextUsage summary error ${Date.now() - started}ms: ${String(error)}`)
        }
      },
      async readSettings() { return claudeSettings(await control({ subtype: 'get_settings' })) },
      async writeSettings(key, value) {
        if (key === 'model') {
          if ((await session.readSettings()).model === value) return
          await control({ subtype: 'set_model', model: value })
          saveClaudeModel(opts.acc, value, userData)
        } else {
          if (value === 'default') { log.warn('claude', 'update_settings does not support deleting effortLevel'); return }
          await control({ subtype: 'update_settings', source: 'userSettings', settings: { effortLevel: value } })
          await control({ subtype: 'apply_flag_settings', settings: { effortLevel: value } })
        }
      },
      async enqueue(prompt, options?: LeadInput) {
        if (dead || !queue && !unsolicited) throw new ClaudeFollowupTurnEnded(t('ai:claudeIdle'))
        // 공식 대조(2026-12-15): VS Code Claude extension.js:2873 — interrupt와 같은 채널에서 이후 io_message도 전달한다.
        writeUser(prompt, options)
        log.info('claude', 'queued input on running process')
      },
      sessionId: initialSessionId,
      ready,
      onNotice(h) { noticeHandler = h },
      onInputSettled(h) { inputSettled = h },
      onPendingChange(h) { pendingChanged = h },
      queuedInput(id) { return canTakeBack && pendingUsers.get(id)?.queued === true },
      sendNowState() {
        if (!canSendNow) return
        if (sendingNow) return 'sending'
        return asking.size || [...pendingUsers.values()].some(input => input.finishCancel) ? 'blocked' : 'ready'
      },
      async sendNow(id) {
        if (session.sendNowState?.() !== 'ready' || !session.queuedInput?.(id)) return
        sendingNow = true
        pendingChanged()
        let delivering = false
        try {
          // VS Code extension.js:2554155 — send_now의 응답은 일반 중지 영수증과 별도로 처리한다.
          const receipt = await logOp('claude', `send now ${id}`, () =>
            control({ subtype: 'interrupt', send_now: true, message_uuid: id }))
          if (receipt.send_now === 'delivering' || receipt.send_now === 'stopped') {
            delivering = !!queue
            return t('ai:sending')
          }
          if (receipt.send_now === 'nothing_waiting') return t('ai:alreadySent')
          throw new Error(t('ai:sendUnknown'))
        } catch (error) {
          if (!unsupportedComposerCall(error)) throw error
          canSendNow = false
          return
        } finally {
          if (!delivering) {
            sendingNow = false
            pendingChanged()
          }
        }
      },
      async cancelInput(id) {
        if (sendingNow) return 'settled'
        const input = pendingUsers.get(id)
        if (!canTakeBack) return 'settled'
        if (!input || !session.queuedInput?.(id)) return 'started'
        if (input.finishCancel) return 'settled'
        return logOp('claude', `cancel input ${id}`, () => new Promise<Outcome>((resolve, reject) => {
          input.finishCancel = resolve
          if (canSendNow) pendingChanged()
          void control({ subtype: 'cancel_async_message', message_uuid: id }).then(receipt => {
            if (receipt.cancelled === true && input.queued && pendingUsers.has(id)) settleInputs([id], 'cancelled')
          }, error => {
            delete input.finishCancel
            if (unsupportedComposerCall(error)) {
              canTakeBack = false
              pendingChanged()
              resolve('settled')
            } else {
              if (canSendNow) pendingChanged()
              reject(error)
            }
          })
        }))
      },
      onUnsolicited(h) { unsolicited = h },
      backgroundActive,
      taskActivity,
      backgroundIds: () => outputUnsupported ? [] : backgroundIds(),
      async backgroundOutput(task_id) {
        if (dead || outputUnsupported || !backgroundIds().includes(task_id)) return
        try {
          const result = await control({ subtype: 'get_task_output', task_id })
          if (dead || !backgroundTasks.has(task_id)) return
          if (result.task_id !== task_id || typeof result.output !== 'string') {
            log.warn('claude', 'get_task_output invalid task or output')
            return
          }
          return { text: stripVTControlCharacters(result.output), truncated: result.truncated === true }
        } catch (error) {
          outputUnsupported = /Unsupported control request subtype/i.test(String(error))
          log.warn('claude', 'get_task_output ' + (outputUnsupported ? 'unsupported' : /timed out/.test(String(error)) ? 'timeout' : 'request failed'))
          if (outputUnsupported) backgroundChanged()
          return
        }
      },
      backgroundTexts: () => taskActivity().backgroundTexts,
      onBackgroundChanged(h) { backgroundChanged = h },
      subagents() { return new Map([...subagents].flatMap(([id, sub]) => sub.background && !sub.ambient ? [[id, sub.state] as const] : [])) },
      onSubagents(h) { subagentsChanged = h },
      onPermission(h) { handler = h },
      async readPermissionMode() { return permissionState() },
      async setPermissionMode(mode) {
        if (!chatPermissionModes.claude.includes(mode) || hiddenModes.has(mode)) throw new Error(t('ai:permissionMode'))
        if (mode === permissionMode) return permissionState()
        const started = Date.now()
        log.info('claude', `permission mode ${permissionMode} -> ${mode} requested`)
        try { await control({ subtype: 'set_permission_mode', mode }) } catch (e) {
          const message = e instanceof Error ? e.message : String(e)
          for (const hidden of unsupportedChatModes(mode, message)) hiddenModes.add(hidden)
          log.error('claude', `permission mode ${mode} refused in ${Date.now() - started}ms: ${message}`)
          throw new Error(t('ai:permissionMode'))
        }
        permissionMode = mode; session.permissionModeFromEvent = false
        log.info('claude', `permission mode set to ${mode} in ${Date.now() - started}ms`)
        return permissionState()
      },
      onPromptSuggestion(h) { suggest = h },
      async *send(prompt, sendOpts) {
        if (queue) throw new Error(t('ai:replying'))
        if (dead) { yield aiError('Claude process exited'); return }
        timing = turnTiming.getStore()
        const current = new EventQueue()
        queue = current; text = ''; resetBlocks(); streamingId = undefined
        if (startupMcpNotice) { current.push(startupMcpNotice); startupMcpNotice = undefined }
        turnStartedAt = Date.now()
        log.info('claude', 'turn start (local input)')
        suggestionExpected = !prompt.trimStart().startsWith('/')
        writeUser(prompt, sendOpts)
        yield* current.read()
      },
      alive() { return !dead },
      async cancel() {
        if (heldText !== undefined && queue) {
          log.info('claude', `background wait cancelled tasks=${backgroundTasks.size}`)
          queue.push({ t: 'done', text: heldText }); finishTurn('cancel while waiting background')
        }
        // 공식 대조(2026-12-15): Claude SDK sdk.mjs:174·VS Code extension.js:2873 — interrupt 제어 응답을 기다린다.
        const receipt = await logOp('claude', 'interrupt', () => control({ subtype: 'interrupt' }))
        // 공식 대조(2026-12-15): Claude SDK sdk.d.ts:5215 — still_queued는 중지 뒤에 실행될 입력 UUID다.
        if (Array.isArray(receipt.still_queued)) {
          const survivors = receipt.still_queued.filter((id: unknown): id is string => typeof id === 'string' && pendingUsers.has(id))
          for (const id of survivors) queuedCommands.add(id)
          log.info('claude', `interrupt still queued: ${survivors.join(', ') || 'none'}`)
        }
        if (Array.isArray(receipt.cancelled)) settleInputs(receipt.cancelled.filter((id: unknown) => typeof id === 'string'), 'interrupt cancelled')
      },
      async close(reason = 'session close') {
        if (opts.role === 'lead') log.info('claude', `${remoteLog()} process close status=${remote.state.status} reason=${reason}`)
        remote.reset()
        if (!dead && backgroundTasks.size) stoppingTasks ??= stopTasks(reason)
        await mods.detach()
        await stoppingTasks
        await killChild(child)
      }
    }
    // 답을 기다리는 Claude 요청(request_id). 거둔 요청(control_cancel_request)에는 답하지 않는다
    const pendingTools = new Map<string, string>()
    const asking = new Set<string>()
    const startAsking = (id: string) => {
      asking.add(id)
      if (canSendNow) pendingChanged()
    }
    const endAsking = (id: string) => {
      const toolId = pendingTools.get(id)
      pendingTools.delete(id)
      const current = toolId && activities.get(toolId)
      if (current && toolId) queue?.push({ t: 'activity', id: toolId, activity: { ...current, status: 'inProgress' } })
      const removed = asking.delete(id)
      if (removed && canSendNow) pendingChanged()
      return removed
    }
    /** 공식 MCP elicitation: AI가 준 schema·URL로 카드를 만들고 ElicitResult(accept·decline + content)로 답한다 */
    const elicit = (requestId: string, r: any) => {
      const started = Date.now()
      const server = typeof r?.mcp_server_name === 'string' ? r.mcp_server_name : 'unknown'
      log.info('claude', `elicitation ${server} start`)
      const answer = (result: { action: 'accept' | 'decline'; content?: Record<string, unknown> }) => {
        if (!endAsking(requestId)) { log.info('claude', `elicitation ${server} withdrawn duration=${Date.now() - started}ms (no answer)`); return }
        write(child, { type: 'control_response', response: { subtype: 'success', request_id: requestId, response: result } })
        log.info('claude', `elicitation ${server} complete ${result.action} duration=${Date.now() - started}ms`)
      }
      startAsking(requestId)
      const card = elicitationCard({ serverName: r?.mcp_server_name, message: r?.message, mode: r?.mode, url: r?.url, schema: r?.requested_schema, order: r?.property_order })
      if (!card) { log.warn('claude', `elicitation ${server} shape not supported, declined`); answer({ action: 'decline' }); return }
      const request: PermissionRequest = { id: requestId, provider: 'claude', accountId: opts.acc.id, accountName: opts.acc.name, accountHome: opts.acc.home, sessionId: session.sessionId,
        kind: 'mcp', tool: `${card.serverName}/elicitation`, detail: card.message, raw: { mcp_server_name: card.serverName, mode: card.mode, url: card.url, cwd: opts.cwd }, card }
      void Promise.resolve().then(() => handler(request)).catch(e => { log.error('claude', `elicitation ${server} error duration=${Date.now() - started}ms: ${String(e)}`); return 'deny' as const })
        .then(a => answer(typeof a === 'object' ? a.decision === 'allow' ? { action: 'accept', ...(a.content ? { content: a.content } : {}) } : { action: 'decline' } : a === 'deny' ? { action: 'decline' } : { action: 'accept' }))
    }
    const edits = new Map<string, { path: string; change: 'create' | 'edit' }>()
    const fail = (message: string) => {
      if (opts.role === 'lead') log.info('claude', `${remoteLog()} process ended status=${remote.state.status} ${message}`)
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error(message)) }
      pending.clear()
      dead = true; remote.reset(); failReady(new Error(message))
      // 답을 받을 프로세스가 없으므로 기다리던 요청도 거둔다(늦은 답은 보내지 않는다)
      for (const id of [...asking]) if (endAsking(id)) cancelPermissionRequest(id)
      const hadBackground = backgroundActive()
      if (backgroundTasks.size) log.info('claude', `background work ended (process exit) tasks=${[...backgroundTasks.keys()].join(',')}`)
      backgroundTasks.clear()
      movingToBackground.clear()
      for (const sub of subagents.values()) if (sub.state === 'started') sub.state = 'interrupted'
      if (hadBackground) backgroundChanged()
      if (subagents.size) subagentsChanged()
      for (const block of thinkingBlocks.values()) stopThinking(block)
      settleInputs([...pendingUsers.keys()], 'process exit')
      queue?.push(aiError(message)); finishTurn('process exit', message)
    }
    child.once('error', e => fail(e.message))
    child.once('exit', (code) => fail(`Claude process exited (${code})`))
    lines(child, m => {
      if (!queue && opts.role === 'lead' && unsolicited && !m.parent_tool_use_id && !m.parent_agent_id &&
          (m.type === 'assistant' || m.type === 'stream_event' || m.type === 'user' && m.isReplay && (pendingUsers.has(m.uuid) || queuedCommands.has(m.uuid) || unacknowledgedSends.has(m.uuid)) ||
            m.type === 'command_lifecycle' && m.state === 'started' && (pendingUsers.has(m.command_uuid) || queuedCommands.has(m.command_uuid) || unacknowledgedSends.has(m.command_uuid)) ||
            m.type === 'control_request' && m.request?.subtype === 'can_use_tool')) {
        queue = new EventQueue(); text = ''; resetBlocks(); streamingId = undefined
        turnStartedAt = Date.now()
        log.info('claude', 'turn start (unsolicited)')
        timing = undefined; suggestionExpected = false
        unsolicited(queue.read())
      }
      if (queue) timing?.mark('first-event')
      if (m.type === 'system' && m.subtype === 'init' && initialized) { mods.receive(m); return }
      if (m.type === 'system' && m.subtype === 'init') {
        initialized = true
        canTakeBack = m.capabilities?.includes('lifecycle_idle_v1') === true
        canSendNow = m.capabilities?.includes('interrupt_send_now_v1') === true
        reportsCommandLifecycle ||= m.capabilities?.includes('msg_lifecycle_v1') === true
      }
      if (m.session_id) session.sessionId = m.session_id
      if (m.type !== 'system') mods.receive(m)
      if (m.type === 'system' && typeof m.permissionMode === 'string') {
        if (m.subtype !== 'init' && m.permissionMode !== permissionMode) session.permissionModeFromEvent = true
        permissionMode = m.permissionMode
        log.info('claude', `permission mode event ${permissionMode}`)
      }
      switch (m.type) {
        case 'control_response': {
          const p = pending.get(m.response?.request_id)
          if (p) {
            clearTimeout(p.timer); pending.delete(m.response.request_id)
            m.response.subtype === 'error' ? p.reject(new Error(m.response.error)) : p.resolve(m.response.response ?? {})
          }
          if (initId && m.response?.request_id === initId && m.response.subtype === 'success') {
            composerOptions = claudeComposerOptions(m.response.response ?? {})
            if (!composerOptions.agents) log.warn('claude', 'initialize agents unavailable; mention control hidden')
            if (!composerOptions.outputStyles) log.warn('claude', 'initialize output styles unavailable; style control hidden')
            this.onCommands(opts.acc, opts.cwd, claudeCommands(m.response.response ?? {}))
            remote.available = m.response.response?.remote_control_available
            remoteChanged()
            markReady()
            if (remoteControlAutoEnable(m.response.response ?? {})) void remote.toggle(true)
          }
          if (initId && m.response?.request_id === initId && m.response.subtype === 'error') failReady(new Error(m.response.error ?? t('ai:claudeFailed')))
          break
        }
        case 'control_request': {
          if (m.request?.subtype === 'hook_callback') {
            void submitPrompt(m.request_id, m.request).catch(error => {
              log.error('claude', `note hook: ${String(error)}`)
              write(child, { type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: errMsg(error) } })
            })
            break
          }
          if (m.request?.subtype === 'elicitation') { elicit(m.request_id, m.request); break }
          // request_user_dialog: 시작 때 dialog kind를 선언하지 않았으므로 오지 않고, 와도 답하면 안 된다(SDK 규칙)
          if (m.request?.subtype === 'request_user_dialog') { log.warn('claude', `undeclared dialog ${m.request.dialog_kind} not answered`); break }
          if (m.request?.subtype !== 'can_use_tool') {
            // 처리하지 않는 요청도 공식 오류 응답으로 답해 턴이 멈추지 않게 한다
            log.warn('claude', `unsupported control ${m.request?.subtype} answered with error`)
            if (typeof m.request_id === 'string') write(child, { type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: `Unsupported control request: ${m.request?.subtype}` } })
            break
          }
          const r = m.request
          startAsking(m.request_id)
          const pending = activities.get(r.tool_use_id)
          if (pending && !pending.question) {
            pendingTools.set(m.request_id, r.tool_use_id)
            queue?.push({ t: 'activity', id: r.tool_use_id, activity: { ...pending, status: 'awaiting_approval' } })
          }
          const tool = r.tool_name ?? 'unknown'
          const server = r.mcp_server?.name
          const input = r.input ?? {}
          const permission: PermissionRequest = { id: m.request_id, provider: 'claude', accountId: opts.acc.id, accountName: opts.acc.name, accountHome: opts.acc.home,
            sessionId: session.sessionId, ...(tool === 'AskUserQuestion' ? { card: { type: 'question' as const, questions: claudeQuestions(input), answers: input.answers } } : tool === 'ExitPlanMode' ? { card: { type: 'plan' as const, input } } : {}), fileAction: tool === 'Write' && input.file_path ? existsSync(path.resolve(opts.cwd, input.file_path)) ? 'edit' : 'create' : undefined, kind: server || tool.startsWith('mcp__') ? 'mcp' : input.command ? 'command' : input.file_path ? 'file' : 'other',
            title: typeof r.title === 'string' ? stripVTControlCharacters(r.title) : undefined, displayName: typeof r.display_name === 'string' ? stripVTControlCharacters(r.display_name) : undefined, description: typeof r.description === 'string' ? stripVTControlCharacters(r.description) : undefined, decisionReason: typeof r.decision_reason === 'string' ? stripVTControlCharacters(r.decision_reason) : undefined, blockedPath: typeof r.blocked_path === 'string' ? stripVTControlCharacters(r.blocked_path) : undefined, canAlwaysAllow: Array.isArray(r.permission_suggestions) && r.permission_suggestions.length > 0 && r.suppress_always_allow_rule !== true,
            tool: server ? `${server}/${tool}` : tool, detail: input.command ?? input.file_path ?? JSON.stringify(input), raw: r, cwd: opts.cwd }
          const started = Date.now()
          log.info('claude', `permission ${tool} start`)
          void Promise.resolve().then(() => handler(permission))
            .catch(e => { log.error('claude', `permission ${tool} error duration=${Date.now() - started}ms: ${String(e)}`); return 'deny' as const }).then(answer => {
              if (!endAsking(m.request_id)) { log.info('claude', `permission ${tool} withdrawn by Claude duration=${Date.now() - started}ms (no answer)`); return }
              log.info('claude', `permission ${tool} complete duration=${Date.now() - started}ms`)
              if (answer === 'always' && !permission.canAlwaysAllow) answer = 'deny'
              const allow = typeof answer === 'object' ? answer.decision === 'allow' : answer !== 'deny'
              const updatedInput = tool === 'AskUserQuestion' && typeof answer === 'object'
                ? { ...input, answers: Object.fromEntries(Object.entries(answer.answers ?? {}).map(([q, labels]) => [q, labels.join(', ')])) } : input
              const message = typeof answer === 'object' ? answer.message || 'Cancelled by user' : 'Denied by host app'
              const activity = activities.get(r.tool_use_id)
              if (activity && !activity.question && !allow) {
                activity.rejection = typeof answer === 'object' ? answer.message ?? '' : ''
                queue?.push({ t: 'activity', id: r.tool_use_id, activity: { ...activity, status: 'rejected' } })
              }
              if (activity?.question && permission.card?.type === 'question') {
                activity.question = allow ? { questions: activity.question.questions, answers: updatedInput.answers }
                  : { questions: activity.question.questions, cancelled: true }
                queue?.push({ t: 'activity', id: r.tool_use_id, activity: { ...activity, status: allow ? 'completed' : 'cancelled' } })
              }
              write(child, { type: 'control_response', response: {
                subtype: 'success', request_id: m.request_id,
                response: allow ? { behavior: 'allow', updatedInput, ...(answer === 'always' ? { updatedPermissions: r.permission_suggestions } : {}) } : { behavior: 'deny', message }
              } })
            })
          break
        }
        // Claude가 자기 요청(허용·질문·입력 요청)을 거둠: 카드를 닫고 늦은 답은 보내지 않는다
        case 'control_cancel_request':
          if (endAsking(m.request_id)) { log.info('claude', `control ${m.request_id} cancelled by Claude`); cancelPermissionRequest(m.request_id) }
          break
        // 공식 대조(2026-12-15): VS Code Claude webview/index.js:285 — started에서 대기 글을 본문으로 옮기고 취소는 해당 UUID만 뺀다.
        case 'command_lifecycle': {
          if (typeof m.command_uuid !== 'string') break
          unacknowledgedSends.delete(m.command_uuid)
          const dropped = m.state === 'cancelled' || m.state === 'discarded' || m.state === 'refused'
          if (m.state === 'queued') {
            queuedCommands.add(m.command_uuid)
            const input = pendingUsers.get(m.command_uuid)
            if (canTakeBack && input) {
              input.queued = true
              pendingChanged()
            }
          }
          else if (m.state === 'started') {
            queuedCommands.delete(m.command_uuid)
            const input = pendingUsers.get(m.command_uuid)
            if (promptNotes.has(m.command_uuid) || input && queue) startedUsers.add(m.command_uuid)
            if (input) {
              delete input.queued
              input.finishCancel?.('started')
              delete input.finishCancel
              if (!queue) pendingChanged()
            }
            if (input && queue) {
              pendingUsers.delete(input.id)
              log.info('claude', `input started: ${input.id}`)
              queue.push(input)
            }
          } else if (dropped || m.state === 'completed') {
            if (dropped || pendingUsers.has(m.command_uuid)) settleInputs([m.command_uuid], m.state)
            else queuedCommands.delete(m.command_uuid)
          }
          if (m.idle === true && !queuedCommands.size && !unacknowledgedSends.size && heldText === undefined && !holdForBackground()) {
            for (const block of thinkingBlocks.values()) stopThinking(block)
            flushLocalReplayReplies()
            queue?.push({ t: 'done', text })
            finishTurn('command_lifecycle idle')
          }
          break
        }
        case 'stream_event':
          // 서브에이전트의 답은 채팅에 그리지 않는다(공식 기록에서도 메인 대화가 아니다)
          if (m.parent_tool_use_id || m.parent_agent_id) break
          if (opts.role !== 'lead' && m.event?.delta?.type === 'thinking_delta' && typeof m.event.delta.thinking === 'string')
            queue?.push({ t: 'thinking', delta: m.event.delta.thinking })
          if (m.event?.type === 'message_start' && typeof m.event.message?.id === 'string') {
            for (const block of thinkingBlocks.values()) stopThinking(block)
            thinkingBlocks.clear()
            streamingId = m.event.message.id
            streamBlocks.clear()
          }
          if (m.event?.type === 'content_block_start') {
            const block = m.event.content_block
            const thinking = claudeThinking(block, undefined)
            if (thinking && streamingId && opts.role === 'lead') {
              const id = claudeThinkingId(streamingId, thinkingBlocks.size)
              thinkingBlocks.set(m.event.index, { id, text: thinking.thinking ?? '', startedAt: Date.now() })
              queue?.push({ t: 'activity', id, activity: { ...thinking, status: 'inProgress' } })
            }
            if (block?.type === 'text') {
              const ordinal = streamBlocks.size
              const initial = typeof block.text === 'string' ? block.text : ''
              streamBlocks.set(m.event.index, { ordinal, streamed: !!initial })
              if (text) text += '\n'
              text += initial
              if (streamingId && initial) queue?.push({ t: 'text', id: claudeTextId(streamingId, ordinal), delta: initial })
            }
            const activity = opts.role === 'lead' ? claudeActivity(block) : undefined
            if (activity) queue?.push({ t: 'activity', id: block.id, activity: { ...activity, status: 'inProgress' } })
          }
          {
            const block = thinkingBlocks.get(m.event?.index)
            if (block && m.event?.delta?.type === 'thinking_delta' && typeof m.event.delta.thinking === 'string') {
              block.text += m.event.delta.thinking
              queue?.push({ t: 'activity', id: block.id, activity: { type: 'thinking', name: 'thinking', status: 'inProgress', thinking: block.text } })
            }
            if (block && m.event?.type === 'content_block_stop') stopThinking(block)
          }
          if (m.event?.delta?.type === 'text_delta' && streamingId) {
            if (!streamBlocks.size && m.event.index === undefined) streamBlocks.set(undefined, { ordinal: 0, streamed: false })
            const block = streamBlocks.get(m.event.index)
            if (block) {
              block.streamed = true
              text += m.event.delta.text
              queue?.push({ t: 'text', id: claudeTextId(streamingId, block.ordinal), delta: m.event.delta.text })
            }
          }
          break
        case 'assistant':
          if (!m.parent_tool_use_id && typeof m.error === 'string') turnError = m.error
          if (m.context_usage && !m.parent_tool_use_id) {
            const context = contextUsage(m.context_usage.total_tokens, m.context_usage.raw_max_tokens)
            if (context) queue?.push({ t: 'context', context })
          }
          // Assistant and user messages share the tool block handling below.
        case 'user': {
          const content = m.message?.content
          const blocks: any[] = Array.isArray(content) ? content : []
          // 보낸 메시지의 공식 되돌림(--replay-user-messages): uuid = 보낼 때 정한 uuid = 세션 기록 uuid. 사람이 아닌 출처(origin.kind: 서브에이전트 보고 등)는 공식 기록 읽기와 같게 빼서 화면 맨 아래에 남지 않게 한다
          if (m.type === 'user' && m.isReplay && !m.parent_tool_use_id && typeof m.uuid === 'string' && !(m.origin?.kind && m.origin.kind !== 'human') && !blocks.some(b => b?.type === 'tool_result')) {
            unacknowledgedSends.delete(m.uuid)
            queuedCommands.delete(m.uuid)
            const pendingInput = pendingUsers.get(m.uuid)
            pendingInput?.finishCancel?.('started')
            pendingUsers.delete(m.uuid)
            const said = typeof content === 'string' ? content : blocks.filter(b => b?.type === 'text').map(b => String(b.text ?? '')).join('\n')
            const images = pendingInput?.images ?? blocks.filter(b => b?.type === 'image' && typeof b.path === 'string').map(b => String(b.path))
            const sentByHost = taggedUserSends.delete(m.uuid)
            const commandText = images.length ? undefined : userLocalCommandText(m, said, sentByHost)
            // 중단 표시는 턴이 끝난 뒤 공식 기록에서 안내로 보인다
            if (commandText === undefined && !interruptedLabel(said) && !startedUsers.has(m.uuid)) {
              if (pendingInput) log.info('claude', `input acknowledged by replay: ${m.uuid}`)
              queue?.push({ t: 'user', id: m.uuid, text: said, ...(images.length ? { images } : {}) })
            }
            else if (queue && commandText?.trim()) localReplayReplies.set(m.uuid, commandText)
          }
          const topLevel = !m.parent_tool_use_id && !m.parent_agent_id
          // 로컬 명령(/config 등) 출력: CLI는 이 합성 assistant(local_command_source)를 사용자 되돌림보다 먼저 보내고,
          // 공식 기록에는 사용자 메시지 다음 system/local_command로 남는다. 여기서는 그리지 않고 result(local_command)의
          // `${user_message_uuid}:local-command` 답으로 사용자 메시지 뒤에 그린다(기록 읽기의 sourceIds와 같은 ID)
          if (m.type === 'assistant' && topLevel && typeof m.local_command_source === 'string') break
          const assistant = m.type === 'assistant' && topLevel
          if (assistant && m.context_usage && typeof m.uuid === 'string' && !blocks.some(b => b?.type === 'text' && b.text)) {
            const output = JSON.stringify(m.context_usage, null, 2)
            text += (text ? '\n' : '') + output
            queue?.push({ t: 'reply', id: m.uuid, text: output })
          }
          for (const [index, block] of blocks.entries()) {
            const thinking = assistant && opts.role === 'lead' && claudeThinking(block, m.thinking_duration_ms)
            if (thinking) {
              const messageId = m.message?.id ?? m.uuid
              if (typeof messageId === 'string') {
                const ordinal = finalizedThinking.get(messageId) ?? 0
                finalizedThinking.set(messageId, ordinal + 1)
                const id = claudeThinkingId(messageId, ordinal)
                const streamed = [...thinkingBlocks.values()].find(value => value.id === id)
                if (streamed) stopThinking(streamed)
                queue?.push({ t: 'activity', id, activity: thinking })
              }
            }
            if (assistant && block.type === 'text' && typeof block.text === 'string') {
              const messageId = typeof m.message.id === 'string' ? m.message.id : undefined
              const ordinal = messageId ? finalizedText.get(messageId) ?? 0 : 0
              if (messageId) finalizedText.set(messageId, ordinal + 1)
              const streamed = (messageId ?? (m.uuid === undefined ? streamingId : undefined)) === streamingId && [...streamBlocks.values()].some(b => b.ordinal === ordinal && b.streamed)
              if (!streamed && block.text) text += (text ? '\n' : '') + block.text
              if (typeof m.uuid === 'string' && block.text.trim()) queue?.push({ t: 'reply',
                id: claudeRecordTextId(m.uuid, index), ...(messageId ? { replaces: claudeTextId(messageId, ordinal) } : {}), text: block.text })
            }
            const activity = assistant && opts.role === 'lead' ? claudeActivity(block) : undefined
            if (activity) {
              const agent = subagents.get(block.id)
              if (agent?.taskId && !agent.ambient) activity.taskId = agent.taskId
              activities.set(block.id, activity)
              queue?.push({ t: 'activity', id: block.id, activity: {
                ...activity, status: activity.taskId && agent ? agent.state === 'started' ? 'running' : agent.state : 'inProgress'
              } })
            }
            if (block.type === 'tool_use') {
              const file = claudeFileTools.has(block.name) ? block.input?.file_path ?? block.input?.notebook_path : undefined
              // 실행 전에 있던 파일인지 봐 둔다: 성공한 도구 결과가 오면 그때 알린다.
              if (typeof file === 'string') edits.set(block.id, { path: file, change: block.name === 'Write' && !existsSync(path.resolve(opts.cwd, file)) ? 'create' : 'edit' })
              queue?.push({ t: 'tool', id: block.id, name: block.name, phase: 'start' })
              const input = block.input
              if (block.name === 'Edit' && typeof input?.file_path === 'string' && typeof input.old_string === 'string' && typeof input?.new_string === 'string') queue?.push({ t: 'diff', id: block.id, text: `file_path: ${input.file_path}\nold_string:\n${input.old_string}\nnew_string:\n${input.new_string}`.slice(0, 20000) })
              if (block.name === 'Write' && typeof input?.file_path === 'string' && typeof input.content === 'string') queue?.push({ t: 'diff', id: block.id, text: `file_path: ${input.file_path}\ncontent:\n${input.content}`.slice(0, 20000) })
              if (block.name === 'TodoWrite' && Array.isArray(input?.todos)) queue?.push({ t: 'todos', items: input.todos.filter((v: any) => typeof v?.content === 'string' && typeof v.status === 'string').map((v: any) => ({ text: v.content, status: v.status, ...(typeof v.activeForm === 'string' ? { activeForm: v.activeForm } : {}) })) })
              if (isClaudeSubagentTool(block.name) && !subagents.has(block.id)) { const e = claudeSubagentStart(block); subagents.set(block.id, { name: e.name, background: block.input?.run_in_background === true, state: e.state }); queue?.push(e) }
            }
            const sub = block.type === 'tool_result' ? subagents.get(block.tool_use_id) : undefined
            const launched = !!sub?.background && !block.is_error
            const ended = topLevel && claudeActivityResult(block)
            const status = launched && ended ? 'running' : ended
            if (status) {
              const activity = activities.get(block.tool_use_id)
              if (activity) {
                // 백그라운드 서브에이전트는 끝 알림에서 같은 줄을 다시 알린다
                if (!sub || sub.taskId && !launched) activities.delete(block.tool_use_id)
                else activity.status = status
                const duration = sub && !launched ? subagentDuration(m.tool_use_result?.totalDurationMs) : undefined
                const result = claudeToolOutput(m, block.tool_use_id)
                if (activity.question) activity.question = claudeQuestionResult(activity.question, block, result)
                const diffs = status === 'completed' ? claudeActivityDiffs(activity, result) : undefined
                queue?.push({ t: 'activity', id: block.tool_use_id, activity: { ...activity, status, ...claudeResultFields(block, result), ...(activity.rejection !== undefined ? { status: 'rejected' } : {}), ...(diffs ? { diffs } : {}), ...(duration !== undefined ? { durationMs: duration } : {}) } })
              }
            }
            if (block.type === 'tool_result') {
              const output = typeof block.content === 'string' ? block.content : Array.isArray(block.content) ? block.content.filter((v: any) => v?.type === 'text' && typeof v.text === 'string').map((v: any) => v.text).join('\n') : ''
              if (output && typeof block.tool_use_id === 'string') queue?.push({ t: 'toolOutput', id: block.tool_use_id, text: output.slice(-20000) })
              const edit = edits.get(block.tool_use_id)
              edits.delete(block.tool_use_id)
              if (edit && !block.is_error) queue?.push({ t: 'file', ...edit })
              queue?.push({ t: 'tool', id: block.tool_use_id, name: block.tool_use_id, phase: 'end', ok: !block.is_error })
              if (launched) subagentsChanged()
              else if (sub?.state === 'started') {
                sub.state = block.is_error ? 'failed' : 'completed'
                queue?.push(claudeSubagentEnd(block.tool_use_id, sub.name, sub.state))
                if (!sub.ambient) {
                  if (sub.background) subagentsChanged()
                  else if (sub.taskId) backgroundChanged()
                }
              }
            }
          }
          break
        }
        case 'rate_limit_event': {
          // 이벤트의 숫자는 쓰지 않는다(실제 이벤트엔 공식 utilization이 없음). 사용량이 바뀌었다는 신호로만 보고 공식 get_usage를 다시 읽는다
          rateLimit = m.rate_limit_info
          log.info('claude', `rate_limit_event: refresh plan usage status=${rateLimit?.status} type=${rateLimit?.rateLimitType}`)
          void this.refreshPlanUsage(opts.acc, (request, ms) => control(request, ms)).then(usage => { if (usage) queue?.push({ t: 'usage', usage }) })
          break
        }
        case 'result': {
          if (m.parent_tool_use_id || m.parent_agent_id) break
          // 공식 대조(2026-12-15): VS Code Claude webview/index.js:285 — result에 든 입력 UUID만 정리하고 나머지 대기 글은 유지한다.
          const ids = [m.user_message_uuid, ...(Array.isArray(m.user_message_uuids) ? m.user_message_uuids : [])]
            .filter((id): id is string => typeof id === 'string')
          if (!ids.length && m.num_turns === 0 && m.origin?.kind === 'task-notification') {
            // 알림이 새 답을 만들지 않았고 남은 작업도 없으면 기다리던 워커 턴을 앞 답으로 끝낸다
            if (heldText !== undefined && !backgroundActive()) { log.info('claude', 'background wait done (no reply turn)'); queue?.push({ t: 'done', text: heldText }); finishTurn('background done') }
            break
          }
          settleInputs(ids, 'result')
          for (const block of thinkingBlocks.values()) stopThinking(block)
          flushLocalReplayReplies()
          if (!m.is_error && m.local_command && m.local_command !== 'compact' && !text && typeof m.result === 'string' && typeof m.user_message_uuid === 'string') {
            const said = localCommandText(m.result)
            if (said.trim()) {
              text = said
              queue?.push({ t: 'reply', id: localCommandReplyId(m.user_message_uuid), text })
            }
          }
          // VS Code webview/index.js:964192,977372 — result는 턴을 끝낸다.
          // SDK TerminalReason이 중단을 가리키면 도구 실행 중 is_error가 함께 와도 정상적으로 턴을 닫는다.
          const interrupted = m.terminal_reason === 'aborted_streaming' || m.terminal_reason === 'aborted_tools'
          if (m.is_error) suggestionExpected = false
          const failure = turnError; turnError = undefined
          if (m.is_error && !interrupted) {
            const error = (m.errors ?? [m.result ?? m.subtype]).join('\n')
            if (failure) log.warn('claude', `turn error code=${failure} limit=${rateLimit?.status} overage=${rateLimit?.overageDisabledReason} errorCode=${rateLimit?.errorCode}`)
            queue?.push(aiError(error, claudeErrorCode(failure), claudeBlock(failure, rateLimit))); finishTurn('result', error)
          } else if (holdForBackground() && queue) {
            const wasWaiting = heldText !== undefined
            heldText = text || m.result || ''
            log.info('claude', `background wait start tasks=${[...backgroundTasks.keys()].join(',')}`)
            if (!wasWaiting) backgroundChanged()
          } else {
            if (heldText !== undefined) log.info('claude', `background wait done origin=${m.origin?.kind ?? ''}`)
            queue?.push({ t: 'done', text: text || m.result || '' })
            finishTurn('result')
          }
          text = ''; resetBlocks(); streamingId = undefined
          break
        }
        case 'prompt_suggestion':
          log.info('claude', `prompt_suggestion received active=${!!queue} expected=${suggestionExpected} hasText=${typeof m.suggestion === 'string' && !!m.suggestion.trim()} listener=${!!suggest}`)
          if (!queue && suggestionExpected && typeof m.suggestion === 'string' && m.suggestion.trim()) {
            suggestionExpected = false
            suggest?.(m.suggestion.trim())
          }
          break
        case 'error': {
          const error = m.error?.message ?? m.message ?? JSON.stringify(m)
          for (const block of thinkingBlocks.values()) stopThinking(block)
          queue?.push(aiError(error)); finishTurn('error', error)
          break
        }
        case 'system':
          if (m.subtype === 'bridge_state') {
            const fields = officialFields(m, ['state', 'bridge_epoch', 'failure_kind', 'recovered', 'detail'])
            log.info('claude', `${remoteLog()} system/bridge_state ${fields.replace(/https?:\/\/\S+/gi, '[URL]').slice(0, 1500)}`)
            // 공식 신호: 다른 연결이 이 세션을 넘겨받았다. 이 실행은 물러나야 하므로 대화에 알려 닫게 한다
            if (opts.role === 'lead' && m.state === 'failed' && m.failure_kind === 'ended_elsewhere')
              noticeHandler?.({ t: 'notice', kind: 'remote-control/ended_elsewhere', label: typeof m.detail === 'string' ? m.detail : '', text: '' })
            break
          } else if (typeof m.content === 'string' && /\bremote[ _-]control\b/i.test(m.content)) {
            log.info('claude', `${remoteLog()} system/${m.subtype ?? ''} ${localCommandText(m.content).replace(/https?:\/\/\S+/gi, '[URL]').slice(0, 1500)}`)
          }
          if (mods.receive(m)) break
          if ((m.subtype === 'local_command_output' || m.subtype === 'local_command') && !m.parent_tool_use_id && typeof m.content === 'string') {
            const said = localCommandText(m.content)
            if (said.trim()) {
              text += (text ? '\n' : '') + said
              if (typeof m.uuid === 'string') queue?.push({ t: 'reply', id: m.uuid, text: said })
            }
          }
          else if (m.subtype === 'init') {
            log.info('claude', `init session ${m.session_id} model ${m.model}`)
            if (opts.role === 'lead' && Array.isArray(m.mcp_servers)) {
              const count = m.mcp_servers.filter((server: any) => server?.status === 'needs-auth').length
              if (count) {
                const notice = { t: 'notice' as const, kind: 'mcp/status', label: 'MCP', text: t('ai:mcpAuth', { count: count }) }
                if (queue) queue.push(notice)
                else startupMcpNotice = notice
              }
            }
            markReady()
          }
          else if (m.subtype === 'background_tasks_changed' && Array.isArray(m.tasks)) {
            const previous = taskActivity()
            // 공식 대조(2026-12-15): VS Code Claude webview/index.js:136·SDK sdk.d.ts:4137 — ambient 작업은 활동 표시에서 제외한다.
            const next = new Map<string, string | null>(m.tasks.flatMap((t: any) => typeof t?.task_id === 'string' && t.ambient !== true
              ? [[t.task_id, t.task_type === 'local_agent' && t.subagent_type !== 'main-session' ? null : typeof t.description === 'string' ? t.description : '']] : []))
            for (const id of backgroundTasks.keys()) if (!next.has(id)) log.info('claude', `background work ended task=${id}`)
            for (const id of next.keys()) if (!backgroundTasks.has(id)) log.info('claude', `background work started task=${id}`)
            const priorIds = backgroundIds()
            hasBackgroundSnapshot = true
            backgroundTasks.clear()
            movingToBackground.clear()
            for (const [id, description] of next) backgroundTasks.set(id, description)
            const current = taskActivity()
            const currentIds = backgroundIds()
            if (priorIds.some((id, index) => id !== currentIds[index]) || previous.subagents !== current.subagents || previous.background !== current.background ||
              previous.backgroundTexts.some((text, index) => text !== current.backgroundTexts[index])) backgroundChanged()
          }
          else if (m.subtype === 'task_updated') {
            const entry = [...subagents].find(([, sub]) => sub.taskId === m.task_id && (!sub.runId || !m.run_id || sub.runId === m.run_id))
            if (!entry) break
            const [id, sub] = entry
            const moved = typeof m.patch?.is_backgrounded === 'boolean' && sub.background !== m.patch.is_backgrounded
            if (moved) {
              sub.background = m.patch.is_backgrounded
              if (sub.background && !backgroundTasks.has(m.task_id)) movingToBackground.add(m.task_id)
              else movingToBackground.delete(m.task_id)
            }
            const status = m.patch?.status
            const ended = claudeTaskState(status === 'killed' ? 'stopped' : status)
            if (ended && sub.state === 'started') moveSubagent(id, sub, ended)
            else if (moved && !sub.ambient) subagentsChanged()
          }
          else if (['task_started', 'task_progress', 'task_notification'].includes(m.subtype)) {
            // 공식 대조(2026-12-15): VS Code Claude webview/index.js:285·SDK sdk.d.ts:6976 — task_started는 task_id·run_id·tool_use_id로 실행을 식별한다.
            let id = [...subagents].find(([, sub]) => sub.taskId !== undefined && sub.taskId === m.task_id)?.[0] ?? (subagents.has(m.tool_use_id) ? m.tool_use_id as string : undefined)
            if (id === undefined && m.subtype === 'task_started' && m.task_type === 'local_agent' && m.subagent_type !== 'main-session' && m.ambient !== true && typeof m.task_id === 'string') {
              const toolId: string = typeof m.tool_use_id === 'string' ? m.tool_use_id : m.task_id
              id = toolId
              subagents.set(toolId, { name: m.subagent_type ?? m.description, background: m.is_backgrounded === true, state: 'interrupted', taskId: m.task_id })
            }
            const sub = id === undefined ? undefined : subagents.get(id)
            const currentRun = sub && (sub.runId && typeof m.run_id === 'string' ? sub.runId === m.run_id
              : sub.toolUseId && typeof m.tool_use_id === 'string' ? sub.toolUseId === m.tool_use_id
                : !sub.runId && (!sub.toolUseId || sub.toolUseId === id))
            if (id !== undefined && sub && m.subtype === 'task_started') {
              const previous = taskActivity().subagents
              sub.taskId = m.task_id
              sub.runId = typeof m.run_id === 'string' ? m.run_id : undefined
              sub.toolUseId = typeof m.tool_use_id === 'string' ? m.tool_use_id : undefined
              if (typeof m.is_backgrounded === 'boolean') sub.background = m.is_backgrounded
              sub.ambient = m.ambient === true
              sub.durationMs = undefined
              if (!sub.ambient && sub.state !== 'started') moveSubagent(id, sub, 'started')
              else if (previous !== taskActivity().subagents) backgroundChanged()
              if (!sub.ambient) publishSubagentActivity(id, sub)
            }
            const ended = m.subtype === 'task_notification' ? claudeTaskState(m.status) : undefined
            if (id !== undefined && sub?.state === 'started' && currentRun && ended && (sub.background || sub.taskId === id)) moveSubagent(id, sub, ended)
            // task_updated가 먼저 끝을 알렸어도 걸린 시간은 이 알림에만 있다
            if (id !== undefined && sub && currentRun && ended && sub.state === ended && !sub.ambient) {
              sub.durationMs = subagentDuration(m.usage?.duration_ms)
              publishSubagentActivity(id, sub)
            }
            // 공식 대조(2026-12-24): VS Code Claude 2.1.337 webview/index.js:285 handleTaskStarted·handleTaskProgress·handleTaskNotification은
            // 새 알림 줄을 넣지 않고 기존 도구 줄에 공식 작업 ID를 연결한다.
          }
          else if (m.subtype === 'status' && (m.status === null || typeof m.status === 'string')) {
            noticeHandler?.({ t: 'notice', kind: 'compaction/status', label: '', text: m.status ?? '' })
          }
          else if (m.subtype === 'compact_boundary') {
            noticeHandler?.({ t: 'notice', kind: 'compaction/status', label: '', text: '' })
            queue?.push({ t: 'notice', kind: 'compact_boundary', label: t('ai:compact'), text: officialFields(m.compact_metadata, ['trigger', 'pre_tokens', 'post_tokens', 'duration_ms']) })
          }
          else if (m.subtype === 'api_retry') queue?.push({ t: 'notice', kind: 'api_retry', label: t('ai:retry'), text: officialFields(m, ['error', 'error_status']), detail: officialFields(m, ['attempt', 'max_retries', 'retry_delay_ms']) })
          else log.debug('claude', `skip system/${m.subtype ?? ''}`)
          break
        default: log.debug('claude', `skip ${m.type}/${m.subtype ?? ''}`)
      }
    })
    this.pluginSessions.add({ account: opts.acc, cwd: opts.cwd, session, mods, reloadFailed: () => {
      if (!dead && opts.role === 'lead') noticeHandler?.({ t: 'notice', kind: 'reload_plugins', label: t('ai:plugins'), text: t('ai:reloadFailed') })
    } })
    child.once('exit', () => { for (const entry of this.pluginSessions) if (entry.session === session) this.pluginSessions.delete(entry) })
    return session
  }
}
