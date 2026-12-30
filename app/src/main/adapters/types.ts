export type Provider = 'claude' | 'codex'
export interface Account { id: string; provider: Provider; name: string; home: string }
/** 사용·지출 한도에 막힌 계정. reason은 화면에 보이는 이유, resetsAt(초)은 AI가 알려 준 풀리는 시각 */
export interface UsageBlock { reason: string; resetsAt?: number }
/** unlimited: 구독 한도(5시간·7일)가 없다고 확인된 계정(windows는 빈 배열) */
export interface Usage { unlimited?: true; blocked?: UsageBlock; windows: { label: string; percent: number; resetsAt?: number; minutes?: number; key?: string }[]; plan?: string; checkedAt: number }
export interface ContextUsage { usedTokens: number; maxTokens: number; breakdown?: { totalTokens: number; maxTokens: number; percentage: number; categories: { name: string; tokens: number }[] } }
export function contextUsage(usedTokens: unknown, maxTokens: unknown): ContextUsage | undefined {
  if (typeof usedTokens !== 'number' || !Number.isSafeInteger(usedTokens) || usedTokens < 0 ||
      typeof maxTokens !== 'number' || !Number.isSafeInteger(maxTokens) || maxTokens <= 0) return
  return { usedTokens, maxTokens }
}
/** 이 대화의 권한 모드. modes는 지금 고를 수 있는 값만(지원되지 않는 값은 뺀다) */
export interface ChatPermissionState { mode: string; modes: string[] }
/** content: MCP elicitation 답(공식 ElicitResult content: 문자열·숫자·참거짓·문자열 목록) */
export type ElicitationValue = string | number | boolean | string[]
export type PermissionAnswer = 'allow' | 'deny' | 'always' | { decision: 'allow' | 'deny'; answers?: Record<string, string[]>; message?: string; content?: Record<string, ElicitationValue> }
/** MCP 서버가 묻는 입력(공식 elicitation). schema·url·message는 AI가 준 값 그대로. order: Claude property_order(없으면 schema 순서) */
export interface ElicitationCard { type: 'elicitation'; serverName: string; message: string; mode: 'form' | 'url'; url?: string; schema?: Record<string, unknown>; order?: string[] }
export interface InputQuestion { id?: string; header: string; question: string; options?: { label: string; description?: string; preview?: string }[] | null; multiSelect?: boolean; isOther?: boolean; isSecret?: boolean }
export interface ClaudeQuestion {
  questions: InputQuestion[]
  answers?: Record<string, string>
  cancelled?: boolean
}
export interface PermissionRequest {
  title?: string; displayName?: string; description?: string; decisionReason?: string; blockedPath?: string
  card?: { type: 'question'; questions: InputQuestion[]; answers?: Record<string, string> } | { type: 'plan'; input: Record<string, unknown> } | ElicitationCard

  id: string; provider: Provider; accountId: string; sessionId: string
  fileAction?: 'create' | 'edit'; accountName?: string; accountHome?: string; canAlwaysAllow?: boolean; taskTitle?: string
  kind: 'command' | 'file' | 'mcp' | 'other'; tool: string; detail: string; raw: unknown
  cwd?: string
}
/**
 * 대화창은 통로다: 화면에 그리는 것은 AI가 공식으로 준 항목뿐이고 모두 AI의 ID로 구분한다.
 * - user: AI가 받은 사용자 메시지를 그대로 돌려준 것(Claude --replay-user-messages의 uuid = 세션 기록 uuid,
 *   Codex userMessage 항목 id, clientId = 한울이 보낸 clientUserMessageId). text는 AI가 받은 원문.
 * - text/reply: Claude message ID와 블록 순번, 또는 Codex item ID로 조각을 연결한다.
 *   Claude 완료 기록은 uuid와 블록 위치로 식별하고 replaces로 같은 조각에 연결한다.
 * - activity: Claude tool_use ID 또는 Codex item ID로 같은 활동의 상태를 갱신한다.
 * 턴 밖에서 공식 기록이 바뀌면(Codex thread/compacted·thread/reverted) Session.onHistoryChanged로 알린다.
 * - done: 턴이 끝났다는 공식 알림(Claude result, Codex turn/completed). text는 이 턴 답 전체(요약·워커 결과용).
 */
export interface TranscriptActivity {
  toolUseResult?: unknown
  displayTitle?: string
  /** Codex MCP 도구 정의의 공식 제목 */
  toolTitles?: import('../../shared/ipc-types').ToolTitles
  /** Codex 파일 변경이 사용자 허용을 기다리는 중 */
  awaitingApproval?: boolean
  rejection?: string
  shellFacts?: { exitCode?: number; noOutput?: boolean }
  name: string
  question?: ClaudeQuestion
  input?: unknown
  type?: string
  server?: string
  status?: string
  durationMs?: number
  exitCode?: number
  thinking?: string
  imagePath?: string
  /** Codex ThreadItem 값(받은 그대로). output은 aggregatedOutput·result·contentItems, input은 arguments */
  command?: string
  commandActions?: unknown[]
  cwd?: string
  /** 실행 중일 때만: item/started가 알려 준 시작 시각 */
  startedAtMs?: number
  changes?: { path: string; change: 'create' | 'edit' | 'delete' }[]
  error?: unknown
  appName?: string
  mcpAppResourceUri?: string
  namespace?: string
  query?: string
  action?: unknown
  /** 서브에이전트 시작 줄: 공식 작업 ID(Claude agentId, Codex agentThreadId) */
  taskId?: string
  /** Codex 협업 도구가 대상으로 삼은 공식 스레드 ID */
  agentThreadIds?: string[]
  agentStates?: Record<string, SubagentState>
}

export function withCodexAgentStates(activity: TranscriptActivity, lookup: (id: string) => SubagentState | undefined): TranscriptActivity {
  const ids = activity.taskId ? [activity.taskId] : activity.agentThreadIds
  if (!ids?.length) return activity
  const states = ids.flatMap(id => {
    const state = lookup(id)
    return state ? [[id, state] as const] : []
  })
  return states.length ? { ...activity, agentStates: { ...activity.agentStates, ...Object.fromEntries(states) } } : activity
}

export const claudeThinkingId = (messageId: string, ordinal: number): string => `${messageId}:thinking:${ordinal}`

export function claudeThinking(block: any, duration: unknown): TranscriptActivity | undefined {
  if (block?.type !== 'thinking') return
  return {
    type: 'thinking', name: 'thinking', thinking: typeof block.thinking === 'string' ? block.thinking : '', status: 'completed',
    ...(typeof duration === 'number' && Number.isSafeInteger(duration) && duration > 0 ? { durationMs: duration } : {})
  }
}

export function claudeQuestions(input: any): InputQuestion[] {
  if (!Array.isArray(input?.questions)) return []
  return input.questions.filter((q: any) => typeof q?.question === 'string').map((q: any) => ({
    ...q, options: Array.isArray(q.options) ? q.options.filter((option: any) => typeof option?.label === 'string') : []
  }))
}

export function claudeActivity(block: any): TranscriptActivity | undefined {
  if (!block || !['tool_use', 'server_tool_use', 'mcp_tool_use'].includes(block.type) ||
      typeof block.id !== 'string' || typeof block.name !== 'string' || !block.name) return
  const questions = block.name === 'AskUserQuestion' ? claudeQuestions(block.input) : []
  return {
    name: block.name,
    ...(typeof block.displayTitle === 'string' ? { displayTitle: block.displayTitle } : {}),
    ...(typeof block.mcpAppResourceUri === 'string' ? { mcpAppResourceUri: block.mcpAppResourceUri } : {}),
    ...(questions.length ? { question: { questions } } : {}),
    ...(block.input !== undefined ? { input: block.input } : {}),
    ...(typeof block.server_name === 'string' ? { server: block.server_name } : {})
  }
}

/** SDK 메시지에는 도구 결과의 본문만 남을 수 있다. 질문 순서와 원문을 기준으로 답을 읽는다. */
export function claudeQuestionResult(question: ClaudeQuestion, block: any, result: any): ClaudeQuestion {
  if (block.is_error) return { questions: question.questions, cancelled: true }
  const text = typeof block.content === 'string' ? block.content : block.content?.[0]?.text
  const answers = question.questions.flatMap(({ question: key }, index) => {
    const answer = result?.answers?.[key] ?? question.answers?.[key]
    if (typeof answer === 'string') return [[key, answer]]
    if (typeof text !== 'string') return []
    const marker = `"${key}"="`
    const start = text.indexOf(marker)
    if (start < 0) return []
    const from = start + marker.length
    const next = question.questions.slice(index + 1).map(q => text.indexOf(`, "${q.question}"="`, from)).find(pos => pos >= 0)
    const end = text.lastIndexOf('"', next ?? text.length)
    return end >= from ? [[key, text.slice(from, end)]] : []
  })
  return { questions: question.questions, answers: Object.fromEntries(answers) }
}

export function claudeActivityResult(block: any): 'failed' | 'completed' | undefined {
  if (typeof block?.tool_use_id !== 'string' || typeof block.type !== 'string' ||
      (block.type !== 'tool_result' && !block.type.endsWith('_tool_result'))) return
  const error = block.is_error || (typeof block.content?.type === 'string' && block.content.type.endsWith('_tool_result_error'))
  return error ? 'failed' : 'completed'
}

const codexActivityTypes = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall',
  'subAgentActivity', 'webSearch', 'imageView', 'imageGeneration', 'contextCompaction'])
/** 작업 줄로 그리지 않는 공식 항목. 여기에도 위에도 없는 종류는 받은 이름과 내용 그대로 보인다 */
const codexOtherTypes = new Set(['userMessage', 'agentMessage', 'plan', 'reasoning', 'hookPrompt', 'sleep', 'enteredReviewMode', 'exitedReviewMode'])

/** 종류별 공식 내용. 없는 값은 넣지 않는다 */
function codexItemContent(item: any): Partial<TranscriptActivity> {
  const text = (key: string, value: unknown) => typeof value === 'string' && value ? { [key]: value } : {}
  const value = (key: string, content: unknown) => content === undefined || content === null ? {} : { [key]: content }
  switch (item.type) {
    case 'commandExecution': return {
      ...text('command', item.command), ...text('cwd', item.cwd),
      ...(Array.isArray(item.commandActions) ? { commandActions: item.commandActions } : {}), ...value('output', item.aggregatedOutput)
    }
    case 'fileChange': return item.changes ? { changes: fileChangeList(item.changes) } : {}
    case 'mcpToolCall': return {
      ...value('input', item.arguments), ...value('output', item.result), ...value('error', item.error),
      ...text('appName', item.appContext?.appName ?? item.appContext?.connectorId), ...text('displayTitle', item.appContext?.actionName), ...text('mcpAppResourceUri', item.mcpAppResourceUri)
    }
    case 'dynamicToolCall': return { ...text('namespace', item.namespace), ...value('input', item.arguments), ...value('output', item.contentItems) }
    case 'webSearch': return { ...text('query', item.query), ...value('action', item.action) }
    default: return {}
  }
}

export function codexActivity(item: any): TranscriptActivity | undefined {
  if (item?.type === 'functionCallOutput') {
    const output = codexFunctionOutput(item)
    return output === undefined ? undefined : { type: item.type, name: item.type, output }
  }
  if (typeof item?.type !== 'string' || !item.type || codexOtherTypes.has(item.type)) return
  if (!codexActivityTypes.has(item.type)) {
    const { id: _id, type, status, ...content } = item
    return { type, name: type, ...(typeof status === 'string' ? { status } : {}), ...(Object.keys(content).length ? { input: content } : {}) }
  }
  // Generated app-server v2 ThreadItem and ImageGenerationItem types.
  const imagePath = item.type === 'imageView' ? item.path :
    item.type === 'imageGeneration' && !item.failure ? item.savedPath : undefined
  const name = item.type === 'subAgentActivity' ? item.agentPath ?? item.agentName : item.tool
  return {
    type: item.type,
    ...(typeof imagePath === 'string' && imagePath ? { imagePath } : {}),
    name: typeof name === 'string' && name ? name : item.type,
    ...(item.type === 'mcpToolCall' && typeof item.server === 'string' ? { server: item.server } : {}),
    ...(typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) && item.durationMs >= 0 ? { durationMs: item.durationMs } : {}),
    ...(item.type === 'commandExecution' && Number.isInteger(item.exitCode) ? { exitCode: item.exitCode } : {}),
    ...(typeof item.status === 'string' ? { status: item.status } :
      item.type === 'subAgentActivity' && typeof item.kind === 'string' ? { status: item.kind } : {}),
    ...codexItemContent(item),
    ...(item.type === 'subAgentActivity' && item.kind === 'started' && typeof item.agentThreadId === 'string' ? { taskId: item.agentThreadId } : {}),
    ...(item.type === 'collabAgentToolCall' ? {
      agentThreadIds: [...new Set<string>([
        ...(Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.filter((id: unknown) => typeof id === 'string' && id) : []),
        ...Object.keys(item.agentsStates ?? {})
      ])]
    } : {})
  }
}

/** VS Code extension 26.1123.101703 shows typed delegation and automation outputs as messages. */
export function codexFunctionOutput(item: any): string | undefined {
  if (item?.type !== 'functionCallOutput' || typeof item.output !== 'string') return
  const output = item.output
  if (item.namespace === 'codex_app' && item.name === 'automation_update') {
    const body = output.trim()
    if (output.startsWith('Automation: ') && output.includes('\nAutomation ID: ') ||
        body.startsWith('<heartbeat>') && body.endsWith('</heartbeat>') &&
        /<current_time_iso>[\s\S]*?<\/current_time_iso>/i.test(body) && /<instructions>[\s\S]*?<\/instructions>/i.test(body)) return output
  }
  if (item.namespace === 'codex_app' && (item.name === 'create_thread' || item.name === 'send_message_to_thread' || item.name === 'handoff_thread') ||
      item.namespace === 'cloud_threads' && item.name === 'send_message') {
    const delegation = /^<codex_delegation>\s*<source_thread_id>[^<]*<\/source_thread_id>\s*(<source_orbit_id>[^<]*<\/source_orbit_id>\s*)?<input>([\s\S]*)<\/input>\s*<\/codex_delegation>$/.exec(output.trim())
    if (delegation && (!delegation[2].includes('<') || !delegation[1] &&
        /^<codex_delegation_content version="1">\s*<source_orbit_id>[^<]*<\/source_orbit_id>\s*<task>[^<]*<\/task>\s*<\/codex_delegation_content>$/.test(delegation[2].trim()))) return output
  }
}

export function codexTurnElapsed(turn: any): number | undefined {
  if (typeof turn?.durationMs === 'number' && Number.isFinite(turn.durationMs) && turn.durationMs >= 0) return turn.durationMs
  if (Number.isFinite(turn?.startedAt) && Number.isFinite(turn?.completedAt)) return Math.max(0, (turn.completedAt - turn.startedAt) * 1000)
}

export function codexAssistantText(item: any): string | undefined {
  if (item?.type !== 'agentMessage' && item?.type !== 'plan') return
  const mode = item.moderation?.display?.mode
  if (mode === 'hide' || mode === 'block') return ''
  return typeof item.text === 'string' ? item.text : undefined
}

export const claudeTextId = (messageId: string, textIndex: number): string => textIndex === 0 ? messageId : `${messageId}:text:${textIndex}`
export const claudeRecordTextId = (uuid: string, index: number): string => index === 0 ? uuid : `${uuid}:${index}`

export type SubagentState = Extract<AiEvent, { t: 'subagent' }>['state']
export type AiErrorCode = 'not_logged_in' | 'limit' | 'model' | 'process' | 'other'
export type AiEvent =
  | { t: 'user'; id: string; clientId?: string; text: string; images?: string[]; display?: import('../../shared/ipc-types').Message[]; beforeId?: string; pendingSends?: string[]; requestId?: string; acknowledged?: boolean }
  | { t: 'inputSettled'; ids: string[]; pendingSends?: string[] }
  /** phase: Codex agentMessage의 공식 구분(commentary·final_answer) */
  | { t: 'text'; id: string; delta: string; phase?: string }
  | { t: 'reply'; id: string; replaces?: string; text: string; phase?: string }
  /** AI가 알려 준 생각 내용(답이 아님, 저장하지 않음). section: 새 생각 덩어리 시작 */
  | { t: 'activity'; id: string; activity: TranscriptActivity }
  | { t: 'thinking'; delta: string; section?: boolean }
  /** id: 공식 도구 호출 ID(Claude tool_use id, Codex 항목 id) */
  | { t: 'tool'; id?: string; name: string; server?: string; phase: 'start' | 'end'; ok?: boolean }
  | { t: 'toolOutput'; id: string; text: string; append?: boolean }
  | { t: 'diff'; text: string; id?: string }
  | { t: 'todos'; items: { text: string; status: string; activeForm?: string }[]; explanation?: string }
  | { t: 'subagent'; id: string; name: string; state: 'started' | 'completed' | 'interrupted' | 'failed' }
  | { t: 'file'; path: string; change: 'create' | 'edit' | 'delete' }
  | { t: 'usage'; usage: Usage }
  | { t: 'context'; context: ContextUsage }
  | { t: 'suggestion'; text: string }
  /** turnStatus: Codex turn/completed의 공식 turn.status */
  | { t: 'done'; text: string; elapsedMs?: number; turnStatus?: string }
  /** 진행 알림(압축·재시도·모델 변경·경고). kind = 공식 메시지 이름, label = 한울의 짧은 한국어 이름, text·detail = 공식 값 그대로 */
  | { t: 'notice'; kind: string; label: string; text: string; detail?: string }
  | { t: 'error'; code: AiErrorCode; message: string; blocked?: UsageBlock }
export interface OpenOptions {
  acc: Account; cwd: string; conversationId?: string; role: 'lead' | 'worker'; model?: string; effort?: string; resumeId?: string
  title?: string; reviewOnly?: boolean; suggestionOnly?: boolean
  instructions: string; instructionsFile?: string; bridge?: { url: string }; mcpServers?: McpServerConfig[]
}
export type McpServerConfig = { name: string } & ({ url: string } | { command: string; args: string[]; env?: Record<string, string> })
export type PermissionHandler = (request: PermissionRequest) => Promise<PermissionAnswer>
/** 사용자가 아닌 입력 표시(워커 결과 전달) */
export type SyntheticInput = { synthetic?: boolean }
export type LeadInput = SyntheticInput & {
  images?: import('../attachments').ImageInput[]
  userMessageId?: string
  note?: string
  /** Claude의 UserPromptSubmit 또는 Codex의 turn/steer에 넣을 현재 모드 안내 */
  leadNote?: (onDelivery: (confirm: () => void) => void) => Promise<string | undefined>
}
export interface Session {
  followupModes?(): import('../../shared/codexFollowups').FollowUpMode[]
  followups?(): import('../conversation/followups').FollowupSnapshot
  onFollowups?(handler: () => void): void
  /** 공식 세션 이름이 바뀌었다(Codex thread/name/updated). null이면 이름이 지워짐 */
  onTitle?(handler: (title: string | null) => void): void
  queueFollowup?(text: string, images?: import('../attachments').ImageInput[]): Promise<boolean>
  deleteFollowup?(id: string, edit?: boolean): Promise<import('../../shared/ipc-types').RestoredInput | undefined>
  queuedInput?(id: string): boolean
  onPendingChange?(handler: () => void): void
  sendNowState?(): import('../../shared/ipc-types').SendNowState | undefined
  sendNow?(id: string, leadNote?: LeadInput['leadNote']): Promise<string | undefined>
  cancelInput?(id: string): Promise<'cancelled' | 'started' | 'settled'>
  interruptFollowup?(): Promise<boolean>
  remoteControl?: Pick<import('./claudeRemoteControl').ClaudeRemoteControl, 'state' | 'available' | 'toggle'> & { pair?(): Promise<void>; close?(): void }
  onRemoteControl?(handler: () => void): void
  ideContextAvailable?: boolean
  claudeOptions?(outputStyle?: string): Promise<import('../../shared/ipc-types').ClaudeComposerOptions>
  sessionId: string
  /** 로그용: Claude 프로세스 번호 */
  pid?: number
  permissionModeFromEvent?: boolean
  /** AI 세션이 받을 준비가 되면 끝난다(Claude: 시작 응답, Codex: 스레드 준비). 프로세스가 죽으면 실패 */
  ready?: Promise<void>
  mcpRequest?(request: Record<string, unknown>): Promise<any>
  /** Claude 공식 rewindFiles(rewind_files): 그 사용자 메시지 때의 파일로 되돌린다. dryRun은 미리 보기 */
  rewindFiles?(userMessageId: string, dryRun: boolean): Promise<import('../../shared/ipc-types').RewindFilesResult>
  /** Official context summary when the provider supports on-demand reads. */
  readContext?(): Promise<ContextUsage | undefined>
  backgroundIds?(): string[]
  backgroundOutput?(id: string): Promise<import('../../shared/ipc-types').BackgroundOutput | undefined>
  backgroundTexts?(): string[]
  onBackgroundChanged?(handler: () => void): void
  /** 이 프로세스가 공식 알림으로 아는 서브에이전트 상태. 키는 화면 줄의 ID 또는 공식 작업 ID(activity.taskId) */
  subagents?(): ReadonlyMap<string, SubagentState>
  /** 서브에이전트 상태가 바뀜(턴 밖 포함) */
  onSubagents?(handler: () => void): void
  onNotice?(handler: (event: Extract<AiEvent, { t: 'notice' }>) => void): void
  onUnsolicited?(handler: (events: AsyncIterable<AiEvent>) => void): void
  onPromptSuggestion?(handler: (suggestion: string) => void): void
  /** 턴 밖에서 공식 기록이 바뀌었다는 알림(Codex thread/compacted·thread/reverted) */
  onHistoryChanged?(handler: () => void): void
  /** model: Codex applies it from this turn on (turn/start). Claude ignores it; the caller reopens with --resume --model. */
  /** Han-ul per-turn context for the model; must not be stored as part of the user message. */
  /** synthetic: 사용자가 아닌 입력(워커 결과). Claude는 공식 isSynthetic 입력으로 보낸다 */
  send(text: string, opts?: LeadInput & { model?: string; effort?: string; ideContext?: import('../../shared/ipc-types').CodexIdeContext }): AsyncIterable<AiEvent>
  cancel(): Promise<void>
  /** 멈춘 뒤에도 프로그램이 살아 있어 이어 쓸 수 있다(없으면 닫고 다시 연다) */
  alive?(): boolean
  /** 연 뒤에 계정 로그인이 바뀌었는데 이 프로그램은 알 수 없다: 다음 메시지 전에 다시 연다 */
  loginChanged?(): boolean
  /** Codex: 가장 최근 send의 turn/start 응답(거부되면 거부). 큐 재시도 판단용 */
  waitForTurnStart?(): Promise<void>
  close(reason?: string): Promise<void>
  onPermission(handler: PermissionHandler): void
  /** 이 대화의 공식 권한 모드(대화별, AI 설정 파일은 쓰지 않음) */
  readPermissionMode?(): Promise<ChatPermissionState>
  /** Claude: 바로 다음 허용 판단부터, Codex: 다음 턴부터 적용 */
  setPermissionMode?(mode: string): Promise<ChatPermissionState>
}
export interface Adapter {
  provider: Provider
  check?(acc: Account): Promise<ProviderCheck>
  checkInstalled(): Promise<{ installed: boolean; version?: string }>
  login(acc: Account): Promise<void>
  /** 진행 중인 공식 로그인 취소(지원하는 AI만) */
  cancelLogin?(acc: Account): Promise<boolean>
  loginStatus(acc: Account): Promise<import('../../shared/ipc-types').LoginStatus>
  /** 공식 상태 명령의 로그인 정보(비밀값 없음) */
  loginInfo?(acc: Account): Promise<import('../../shared/ipc-types').LoginInfo>
  /** 공식 로그아웃 명령(claude auth logout · codex logout) */
  logout?(acc: Account): Promise<void>
  /** 그 폴더에서 쓸 수 있는 '/' 명령(AI 쪽 목록만) */
  listCommands?(acc: Account, cwd: string): Promise<import('../../shared/ipc-types').SlashCommand[]>
  supportsImages?(acc: Account, model: string): Promise<boolean>
  listEfforts?(acc: Account): Promise<string[]>
  listModels(acc: Account): Promise<string[]>
  /** Per-model details from the CLI, in CLI order. */
  listModelInfo?(acc: Account): Promise<import('../../shared/ipc-types').ModelInfo[]>
  readUsage(acc: Account): Promise<Usage>
  /** 팀원 실행이 오류 문장만 주는 AI에서, 끝난 턴의 공식 오류 코드로 한도에 막혔는지 읽는다 */
  failureBlock?(acc: Account, sessionId: string): Promise<UsageBlock | undefined>
  open(opts: OpenOptions): Promise<Session>
}

export interface ProviderCheck {
  installed: boolean; version?: string; login: import('../../shared/ipc-types').LoginStatus
  models?: string[]; efforts?: string[]; modelInfo?: import('../../shared/ipc-types').ModelInfo[]
}

/** 공식 elicitation 요청 → 카드. 모양이 다르면(필수 값 없음, form인데 properties 없음) undefined: 보이지 않고 거절로 답한다 */
export function elicitationCard(r: { serverName: unknown; message: unknown; mode: unknown; url?: unknown; schema?: unknown; order?: unknown }): ElicitationCard | undefined {
  if (typeof r.serverName !== 'string' || typeof r.message !== 'string') return
  if (r.mode === 'url') return typeof r.url === 'string' && r.url ? { type: 'elicitation', serverName: r.serverName, message: r.message, mode: 'url', url: r.url } : undefined
  if (r.mode !== undefined && typeof r.mode !== 'string') return
  const schema = r.schema as Record<string, unknown> | null | undefined
  if (!schema || typeof schema !== 'object' || Array.isArray(schema) || !schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties)) return
  const order = Array.isArray(r.order) && r.order.every(k => typeof k === 'string') ? r.order as string[] : undefined
  return { type: 'elicitation', serverName: r.serverName, message: r.message, mode: 'form', schema, ...(order ? { order } : {}) }
}

/** 공식 값 몇 개를 `이름=값` 줄로(없는 값은 뺀다) */
export function officialFields(value: Record<string, unknown> | null | undefined, keys: string[]): string {
  return keys.flatMap(k => value?.[k] === undefined || value[k] === null || typeof value[k] === 'object' ? [] : [`${k}=${String(value[k])}`]).join(' ')
}

/** Codex fileChange 항목의 changes(배열 또는 경로 키 객체) → 파일 이벤트 목록 */
export function fileChangeList(changes: unknown): { path: string; change: 'create' | 'edit' | 'delete' }[] {
  const entries: [string | undefined, any][] = Array.isArray(changes) ? changes.map(c => [c?.path, c])
    : changes && typeof changes === 'object' ? Object.entries(changes) : []
  return entries.flatMap(([file, c]) => {
    if (typeof file !== 'string' || !file) return []
    const kind = String(c?.kind?.type ?? c?.kind ?? c?.type ?? '')
    return [{ path: file, change: kind === 'add' ? 'create' as const : kind === 'delete' ? 'delete' as const : 'edit' as const }]
  })
}
