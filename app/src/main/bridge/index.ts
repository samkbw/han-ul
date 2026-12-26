import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { McpServerConfig } from '../adapters/types'
import { log, logOp } from '../log'
import { ToolContent } from './toolContent'
import { FAVORITE_FORMS } from '../../shared/favorites'
import { connectorConfig, connectorKey, removeDiscovery, writeDiscovery } from './connector'

export type Tool = { name: string; description: string; inputSchema: Record<string, unknown> }
export type ToolHandler = (name: string, args: any) => unknown | Promise<unknown>
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
const string = { type: 'string' }
const taskId = object({ taskId: string }, ['taskId'])
const scheduleFields = {
  notifications: { type: 'boolean', description: '생략하면 새 일정의 알림 기본값 또는 변경 전 설정을 사용.' },
  title: string, notes: string,
  date: { ...string, description: '시작일 YYYY-MM-DD. 날짜 없는 할 일은 생략, 반복을 지정하면 오늘부터 시작.' },
  endDate: { ...string, description: '선택 사항인 종료일 YYYY-MM-DD.' },
  time: { type: ['string', 'null'], description: '시작 시간 HH:mm. 생략 또는 null이면 시간 없는 일정.' },
  endTime: { type: ['string', 'null'], description: '시간 지정 일정의 종료 시간 HH:mm. 생략하면 시작 1시간 뒤, null이면 종료 시간 없음.' },
  interval: { type: 'integer', enum: [1, 2] },
  monthRule: { type: 'string', enum: ['date', 'lastDay', 'lastWeekday', 'lastWeek'] },
  monthDay: { type: 'integer', minimum: 1, maximum: 31 },
  weekend: { type: 'string', enum: ['keep', 'skip', 'previous', 'next'] },
  repeat: { type: 'string', enum: ['once', 'daily', 'weekly', 'monthly'] },
  weekdays: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, description: '요일 반복. 일요일 0, 토요일 6.' },
  reminders: { type: 'array', description: '알림 목록. 시간 일정은 미리 알림(before, 0은 정각)과 완료 전까지 반복하는 다시 알림(repeat, 시작 후 분 단위). 생략 시 설정의 미리 알림과 정각. 하루 일정은 그날 아침, 기간 업무는 시작일·종료 1일 전·종료일 아침. 빈 배열은 알림 없음.',
    items: { oneOf: [
      object({ kind: { const: 'before' }, minutes: { type: 'integer', minimum: 0, maximum: 10080 } }, ['kind', 'minutes']),
      object({ kind: { const: 'repeat' }, minutes: { type: 'integer', minimum: 1, maximum: 10080 } }, ['kind', 'minutes']),
      object({ basis: { type: 'string', enum: ['start', 'end'] }, daysBefore: { type: 'integer', minimum: 0 }, time: { ...string, description: 'HH:mm' } }, ['basis', 'daysBefore', 'time'])
    ] } }
}
const common: Tool[] = [
  { name: 'get_usage', description: '계정별 사용량과 초기화 시각, 팀원 제외 여부(teamExcluded: 직접 제외, autoExcluded: 자동 단독 전환으로 빠진 이유)', inputSchema: object({}) },
  { name: 'open_url', description: '이 작업의 프로젝트에 있는 한울 고급 모드 브라우저에서 웹 주소나 로컬 파일 경로를 열고 탭 ID를 받습니다. Markdown은 Preview에서 엽니다. 기본 모드에서는 고급 모드 안내를 반환합니다. 화면 확인과 결과 표시는 한울을 우선하고, 사용자가 요청하거나 한울에서 열 수 없을 때만 external=true를 사용하세요.', inputSchema: object({ url: string, external: { type: 'boolean' } }, ['url']) },
  { name: 'open_preview', description: '이 작업의 프로젝트에 있는 한울 고급 모드 Preview에 이미지, Markdown, HTML, PDF 등의 파일을 표시하고 탭 ID를 받습니다. 프로젝트 상대 경로와 프로젝트 밖 절대 경로를 받습니다. 기본 모드에서는 고급 모드 안내를 반환합니다.', inputSchema: object({ path: string }, ['path']) },
  { name: 'view_browser', description: '한울 고급 모드 브라우저·Preview 탭을 봅니다. screenshot은 화면 그림, text는 글과 버튼·입력칸 번호(ref), console은 오류. tabId를 생략하면 보고 있는 탭. 처음 보는 사이트는 사용자에게 허용을 묻습니다.', inputSchema: object({ view: { type: 'string', enum: ['screenshot', 'text', 'console'] }, tabId: string }, ['view']) },
  { name: 'use_browser', description: '한울 브라우저·HTML Preview 탭에서 누르고(click) 입력하고(type, 기존 글을 바꿈) 키를 누르고(press) 스크롤(scroll)·이동(go)합니다. ref는 view_browser text의 번호.', inputSchema: object({ action: { type: 'string', enum: ['click', 'type', 'press', 'scroll', 'go'] }, ref: string, text: string, key: { ...string, description: 'Enter, Tab, Escape, ArrowDown 등' }, direction: { type: 'string', enum: ['up', 'down'] }, url: { ...string, description: '주소 또는 back, forward, reload' }, tabId: string }, ['action']) },
  { name: 'list_addons', description: '애드온 목록', inputSchema: object({}) },
  { name: 'create_addon', description: '아직 사용할 수 없음', inputSchema: object({}) }
]
export const leadTools: Tool[] = [
  { name: 'propose_favorite', description: '사용자에게 즐겨찾기 초안을 보입니다. 사용자가 확인 카드에서 저장해야 등록됩니다.', inputSchema: object({
    title: string, form: { type: 'string', enum: Object.keys(FAVORITE_FORMS) },
    content: { ...string, description: '실행 지시문·공식 스킬 이름·애드온 ID·웹 주소·파일 전체 경로 중 형태에 맞는 값.' },
    skill: { type: 'boolean', description: 'method의 내용이 공식 스킬 이름이면 true. 접두 기호 없이 이름만 입력.' }
  }, ['title', 'form', 'content']) },
  { name: 'list_favorites', description: '저장된 즐겨찾기 목록과 ID를 조회합니다.', inputSchema: object({}) },
  { name: 'set_schedule_notifications', description: '일정 알림을 켜거나 끕니다. 반복 일정은 모든 회차에 적용합니다.', inputSchema: object({
    id: string, enabled: { type: 'boolean' }
  }, ['id', 'enabled']) },
  { name: 'add_schedule', description: '한울 일정, 기간 업무 또는 날짜 없는 할 일을 등록합니다. 시간 지정 일정끼리 겹쳐도 등록할 수 있습니다.', inputSchema: object(scheduleFields, ['title']) },
  { name: 'change_schedule', description: '한울 일정 내용을 변경하거나 날짜 없이 할 일로 옮깁니다. 반복 일정은 지정 회차에 적용합니다.', inputSchema: object({
    id: string, occurrenceDate: { ...string, description: '변경할 회차 날짜, 날짜 없는 할 일은 빈 문자열.' },
    ...scheduleFields
  }, ['id', 'occurrenceDate', 'title']) },
  { name: 'search_schedules', description: '제목, 상세 내용, 날짜, 상태로 일정을 검색합니다.', inputSchema: object({
    query: string, offset: { type: 'integer', minimum: 0 }
  }) },
  { name: 'mark_schedule', description: '지정 회차를 완료, 완료 해제, 보류, 취소 또는 삭제합니다.', inputSchema: object({
    id: string, date: { ...string, description: '회차 날짜 YYYY-MM-DD, 날짜 없는 할 일은 빈 문자열.' },
    state: { type: 'string', enum: ['complete', 'pending', 'later', 'cancelled', 'deleted'] }
  }, ['id', 'date', 'state']) },
  { name: 'drop_schedule', description: '앞으로 진행하지 않을 일정과 반복 전체를 드롭합니다. 기록은 남깁니다.', inputSchema: object({ id: string, date: string }, ['id']) },
  { name: 'list_schedules', description: '오늘·진행 중·다가오는·지난 일정과 날짜 없는 할 일을 조회합니다. 완료 체크에는 일정 ID와 회차 시작 날짜가 필요합니다.', inputSchema: object({
    offset: { type: 'integer', minimum: 0, description: '오래된 지난 일정에서 건너뛸 회차 수.' }
  }) },
  { name: 'complete_schedule', description: '일정의 지정 회차를 완료합니다.', inputSchema: object({ id: string, date: { ...string, description: '회차 날짜 YYYY-MM-DD' } }, ['id', 'date']) },
  { name: 'switch_lead', description: '사용자가 리드 변경을 요청하면 현재 답변을 끝낸 뒤 이 대화의 리드를 바꿉니다. 같은 AI의 다른 계정도 지정할 수 있습니다. CLI에서도 새 리드는 한울 채팅으로 엽니다.', inputSchema: object({ provider: { type: 'string', enum: ['claude', 'codex'] }, account: { ...string, description: 'get_usage에서 확인한 대상 계정 ID(accountId). 생략하면 해당 AI의 기본 계정을 씁니다.' }, model: string }, ['provider']) },
  { name: 'dispatch_tasks', description: '팀원에게 일을 맡기고 즉시 작업 번호를 받습니다. files가 비면 prompt에 read-only임을 명시하세요.', inputSchema: object({ tasks: { type: 'array', minItems: 1, items: object({ title: string, prompt: string, files: { type: 'array', items: string }, worker: { ...string, description: '기본은 생략: 한울이 팀원 규칙(사용량·리드 여유)대로 배정합니다. 한쪽 AI에만 있는 기능이 필요할 때만 Claude, Codex 또는 등록된 계정 ID를 지정하세요(지정하면 규칙 비교 없이 그 계정에 맡깁니다).' }, model: string, effort: string }, ['title', 'prompt', 'files']) } }, ['tasks']) },
  { name: 'continue_task', description: '같은 팀원 세션에서 관련 후속 작업 또는 질문 답변', inputSchema: object({ taskId: string, prompt: string }, ['taskId', 'prompt']) },
  { name: 'wait_task', description: '작업이 끝나거나 질문할 때까지 기다렸다가 상태와 결과(또는 질문)를 돌려줍니다. 시간이 다 되면 지금 상태만 돌려주니 다시 부르세요.', inputSchema: object({ taskId: string, timeoutSeconds: { type: 'number', minimum: 1, maximum: 1800 } }, ['taskId']) },
  { name: 'task_status', description: '작업 상태 목록. 작업 번호를 주면 해당 작업의 결과도 조회합니다.', inputSchema: object({ taskId: string }) },
  { name: 'cancel_task', description: '작업 중지', inputSchema: taskId },
  { name: 'set_team_excluded', description: '사용자가 요청할 때만 계정을 팀원에서 제외하거나 다시 넣습니다(팀원 창의 팀원 제외 스위치와 같고 모든 대화에 적용). 한 계정만 바꿀 수도 있습니다. 단독 모드 요청이면 리드가 아닌 계정을 모두 제외하고, 다시 팀으로 쓰자는 요청이면 그때 제외한 계정을 다시 넣습니다. 진행 중인 작업은 계속됩니다.', inputSchema: object({ accountIds: { type: 'array', minItems: 1, items: { ...string, description: 'get_usage의 accountId' } }, excluded: { type: 'boolean', description: 'true면 제외, false면 다시 팀원으로' } }, ['accountIds', 'excluded']) },
  { name: 'keep_team', description: '사용자가 팀원 배정 기준을 넘어도 한울 AI 팀(오케스트라)을 계속 쓰자고 요청하면 호출합니다. 이 대화의 팀 계속 쓰기 스위치를 켜고 새 작업 배정에 팀원 배정 기준(teammateStopPercent)을 적용하지 않습니다. 사용 한도(99% 이상)에 도달한 계정, 팀원에서 제외된 계정, 로그아웃 계정은 계속 빠집니다.', inputSchema: object({}) }, ...common
]
export const workerTools: Tool[] = [
  { name: 'ask_lead', description: '총괄에 질문한 뒤 이번 턴을 끝내고 답변을 기다리세요.', inputSchema: object({ question: string }, ['question']) }, ...common
]

/** tools: 역할의 도구 목록(실행 중 바뀌지 않는다) */
type Endpoint = { tools: Tool[]; call: ToolHandler }
export type Restored = { role: 'lead' | 'worker'; call: ToolHandler }
const sameToken = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/**
 * Stateless streamable HTTP: both official Windows CLIs support JSON responses.
 * discoveryFile가 있으면 AI에게는 실행마다 같은 stdio 연결기 설정을 주고(connector.ts), 연결기는 연결 파일의 포트·토큰으로 여기에 넘긴다.
 * 그때 팀 도구 요청은 토큰 머리(X-Hanul-Token)가 맞아야 받는다. 없으면(시험) 예전처럼 주소 자체가 비밀인 http 설정을 준다.
 */
export class Bridge {
  private server?: Server
  private endpoints = new Map<string, Endpoint>()
  private starting?: Promise<void>
  private port = 0
  private hooks = new Map<string, (body: any) => void>()
  /** 공식 http 훅의 답에 붙일 내용(예: Claude CLI UserPromptSubmit 추가 문맥). 없으면 {} */
  hookExtra: (body: any) => Promise<Record<string, unknown> | undefined> = async () => undefined
  private readonly token = randomUUID()
  private discoveryFile?: string
  /** 이번 실행에 모르는 키(앱을 다시 켜기 전에 AI에 준 설정): 저장해 둔 연결로 찾는다 */
  private lookup?: (key: string) => Restored | undefined
  configure(options: { discoveryFile: string; lookup?: (key: string) => Restored | undefined }): void {
    this.discoveryFile = options.discoveryFile
    this.lookup = options.lookup
  }
  /** Claude Code 공식 http 훅을 받을 주소(POST JSON 본문 = 훅 입력). */
  async hookUrl(handler: (body: any) => void): Promise<string> {
    await this.start()
    const token = `/hook/${randomUUID()}`
    this.hooks.set(token, handler)
    return `http://127.0.0.1:${this.port}${token}`
  }
  revokeHook(url: string): void { this.hooks.delete(new URL(url).pathname) }
  /** key: 실행마다 같아야 하는 연결 키(리드는 저장해 둔 키). 없으면 새로 만든다 */
  async endpoint(role: 'lead' | 'worker', call: ToolHandler, key: string = randomUUID()): Promise<McpServerConfig> {
    await this.start()
    this.endpoints.set(`/${key}`, { tools: role === 'lead' ? leadTools : workerTools, call })
    return this.discoveryFile ? connectorConfig(this.discoveryFile, key) : { name: 'hanul', url: `http://127.0.0.1:${this.port}/${key}` }
  }
  private find(url: string): Endpoint | undefined {
    const found = this.endpoints.get(url)
    if (found || !this.lookup) return found
    let key: string
    try { key = decodeURIComponent(url.slice(1)) } catch { return undefined }
    const restored = this.lookup(key)
    if (!restored) return undefined
    const endpoint = { tools: restored.role === 'lead' ? leadTools : workerTools, call: restored.call }
    this.endpoints.set(url, endpoint)
    log.info('bridge', `endpoint restored ${key}`)
    return endpoint
  }
  /** 앱 시작 때 바로 열어 둔다(앱을 다시 켠 뒤 이미 실행 중인 AI가 연결기로 부를 수 있게) */
  async start(): Promise<void> {
    if (!this.starting) this.starting = logOp('bridge', 'listen', async () => {
      this.server = createServer(async (req, res) => {
        const hook = this.hooks.get(req.url ?? '')
        if (hook && req.method === 'POST') {
          let extra: Record<string, unknown> | undefined
          try {
            const chunks: Buffer[] = []
            for await (const part of req) chunks.push(part)
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
            hook(body)
            extra = await this.hookExtra(body)
          } catch (e) { log.warn('bridge', `hook: ${String(e)}`) }
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(extra ?? {})); return
        }
        if (this.discoveryFile && !this.hooks.has(req.url ?? '')) {
          const given = req.headers['x-hanul-token']
          if (typeof given !== 'string' || !sameToken(given, this.token)) { res.writeHead(401).end(); return }
        }
        if (this.discoveryFile && req.method === 'GET' && req.url === '/connector-lifetime') {
          // 서버가 닫히면 연결도 닫힌다. 연결기가 별도 주기 조회 없이 종료를 감지한다.
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
          res.flushHeaders()
          return
        }
        const endpoint = this.find(req.url ?? '')
        if (!endpoint) { res.writeHead(404).end(); return }
        if (req.method !== 'POST') { res.writeHead(405).end(); return }
        try {
          const chunks: Buffer[] = []
          let bytes = 0
          for await (const part of req) { bytes += part.length; if (bytes > 1024 * 1024) throw new Error('요청이 너무 큽니다.'); chunks.push(part) }
          const message = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (message.id === undefined) { res.writeHead(202).end(); return }
          let result: unknown
          if (message.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'han-ul', version: '0.1.0' } }
          else if (message.method === 'ping') result = {}
          else if (message.method === 'tools/list') result = { tools: endpoint.tools }
          else if (message.method === 'tools/call') {
            if (!endpoint.tools.some(tool => tool.name === message.params?.name)) throw new Error('이 역할에서 쓸 수 없는 도구입니다.')
            try {
              const value = await logOp('bridge', message.params.name, () => endpoint.call(message.params.name, message.params.arguments ?? {}))
              result = { content: value instanceof ToolContent ? value.content : [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] }
            } catch (e) { result = { isError: true, content: [{ type: 'text', text: String(e) }] } }
          } else { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Unknown method' } })); return }
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
        } catch (error) { log.warn('bridge', `bad MCP request: ${error}`); res.writeHead(400).end() }
      })
      await new Promise<void>((ok, fail) => { this.server!.once('error', fail); this.server!.listen(0, '127.0.0.1', () => ok()) })
      this.port = (this.server.address() as { port: number }).port
      if (this.discoveryFile) writeDiscovery(this.discoveryFile, { port: this.port, token: this.token, pid: process.pid })
    })
    // 실패하면 기억해 두지 않는다(다음 호출에서 다시 연다)
    try { await this.starting } catch (e) { this.server?.close(); this.server = undefined; this.starting = undefined; throw e }
  }
  revoke(config: McpServerConfig): void { const key = connectorKey(config); if (key) this.endpoints.delete(`/${key}`) }
  async close(): Promise<void> {
    await this.starting?.catch(() => undefined)
    if (this.discoveryFile && this.starting) removeDiscovery(this.discoveryFile, this.token)
    this.endpoints.clear(); this.hooks.clear()
    this.server?.closeAllConnections()
    if (this.server) await new Promise<void>(ok => this.server!.close(() => ok()))
  }
}
