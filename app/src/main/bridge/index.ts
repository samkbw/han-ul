import { randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { McpServerConfig } from '../adapters/types'
import { log, logOp } from '../log'
import { ToolContent } from './toolContent'
import { ADDON_KINDS } from '../../shared/addons'
import { connectorConfig, connectorKey, removeDiscovery, writeDiscovery } from './connector'

export type Tool = { name: string; description: string; inputSchema: Record<string, unknown> }
export type ToolHandler = (name: string, args: any) => unknown | Promise<unknown>
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
const string = { type: 'string' }
const taskId = object({ taskId: string }, ['taskId'])
const scheduleFields = {
  notifications: { type: 'boolean', description: 'Omit to use the default notification setting for new schedules or keep the previous setting.' },
  title: string, notes: string,
  date: { ...string, description: 'Start date YYYY-MM-DD. Omit for undated tasks. Recurring tasks start today if omitted.' },
  endDate: { ...string, description: 'Optional end date YYYY-MM-DD.' },
  time: { type: ['string', 'null'], description: 'Start time HH:mm. Omit or use null for an untimed event.' },
  endTime: { type: ['string', 'null'], description: 'End time HH:mm for timed events. Defaults to one hour after the start. Use null for no end time.' },
  interval: { type: 'integer', enum: [1, 2] },
  monthRule: { type: 'string', enum: ['date', 'lastDay', 'lastWeekday', 'lastWeek'] },
  monthDay: { type: 'integer', minimum: 1, maximum: 31 },
  weekend: { type: 'string', enum: ['keep', 'skip', 'previous', 'next'] },
  repeat: { type: 'string', enum: ['once', 'daily', 'weekly', 'monthly'] },
  weekdays: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, description: 'Weekly recurrence. Sunday is 0 and Saturday is 6.' },
  reminders: { type: 'array', description: 'Reminders. Timed events support advance reminders (before, 0 at start) and repeated reminders until completion (repeat, minutes after start). Defaults to configured advance reminders and start time. All-day events use that morning. Spanning tasks use the mornings of the start date, day before the end and end date. An empty array disables reminders.',
    items: { oneOf: [
      object({ kind: { const: 'before' }, minutes: { type: 'integer', minimum: 0, maximum: 10080 } }, ['kind', 'minutes']),
      object({ kind: { const: 'repeat' }, minutes: { type: 'integer', minimum: 1, maximum: 10080 } }, ['kind', 'minutes']),
      object({ basis: { type: 'string', enum: ['start', 'end'] }, daysBefore: { type: 'integer', minimum: 0 }, time: { ...string, description: 'HH:mm' } }, ['basis', 'daysBefore', 'time'])
    ] } }
}
const ADDON_TOOL = `New add-ons need request. Include usage with expected results. Card columns 1-4, height 40-240 px (default 52). All CSS except app-region. Omit caution to retain it on edit, pass empty text to remove it. Card CSS targets .card, .icon and .name, data URLs only. Page theme variables: --bg, --fg, --bg-soft, --border, --accent, --muted. Draft a new add-on or an edit. The user saves it on a confirmation card. Kinds: page (HTML app), script (runs on this PC without AI), prompt (text put in the message box), link, file.
Pages run offline in a sandbox without Node. Put everything in the add-on's own files and declare anything else in uses. Pages can call these async functions: hanul.insertText(text) puts text in the message box, hanul.sendToAI(text) sends it, hanul.copy(text), hanul.saveFile(name, data), hanul.openLink(url), hanul.callTool(server, tool, args), hanul.runScript(file, input) returns { output, error, exitCode, stopped }, hanul.storage.get(key), hanul.storage.set(key, value). Use hanul.storage instead of localStorage.
Scripts read one JSON line from standard input and print the result to standard output.`
const common: Tool[] = [
  { name: 'get_usage', description: 'Get usage, reset times and team exclusions by account (teamExcluded for manual exclusions, autoExcluded for automatic solo mode reasons).', inputSchema: object({}) },
  { name: 'open_url', description: 'Open a URL or local path in the Han-ul advanced browser for this project and return a tab ID. Markdown opens in Preview. Basic mode returns guidance on advanced mode. Prefer Han-ul for inspection and display. Use external=true only on user request or when Han-ul cannot open it.', inputSchema: object({ url: string, external: { type: 'boolean' } }, ['url']) },
  { name: 'open_preview', description: 'Show images, Markdown, HTML, PDFs and other files in advanced mode Preview for this project. Returns a tab ID. Accepts project-relative paths and absolute paths outside the project. Basic mode returns guidance on advanced mode.', inputSchema: object({ path: string }, ['path']) },
  { name: 'view_browser', description: 'Inspect a browser or Preview tab in advanced mode. screenshot shows the screen, text shows content and button and field references (ref), console shows errors. Omit tabId for the active tab. New sites require user approval.', inputSchema: object({ view: { type: 'string', enum: ['screenshot', 'text', 'console'] }, tabId: string }, ['view']) },
  { name: 'use_browser', description: 'Click, type (replace existing text), press a key, scroll or navigate (go) in the Han-ul browser or HTML Preview. Use ref from view_browser text.', inputSchema: object({ action: { type: 'string', enum: ['click', 'type', 'press', 'scroll', 'go'] }, ref: string, text: string, key: { ...string, description: 'Enter, Tab, Escape, ArrowDown, etc.' }, direction: { type: 'string', enum: ['up', 'down'] }, url: { ...string, description: 'URL or back, forward, reload' }, tabId: string }, ['action']) },
  { name: 'list_addons', description: 'List the user\'s add-ons with IDs, types and what they use.', inputSchema: object({}) },
  { name: 'read_addon', description: 'Read an add-on with its files. Read it before editing.', inputSchema: object({ id: string }, ['id']) },
  { name: 'run_addon', description: 'Run a script add-on and return its output. The user is asked for permission the first time and after changes.', inputSchema: object({
    id: string, input: { description: 'Any JSON value. The script receives it as one JSON line on standard input.' }
  }, ['id']) },
  { name: 'read_addon_history', description: 'Read this conversation through answerId. Continue with offset=next until null.', inputSchema: object({ answerId: string, offset: { type: 'integer' } }, ['answerId']) },
  { name: 'test_addon', description: 'Test a draft ID once with permission. Omit file for script entry, specify a declared uses.scripts file for page. Never test writes or external sends.', inputSchema: object({ id: string, input: { description: 'JSON input' }, file: string }, ['id']) },
  { name: 'create_addon', description: ADDON_TOOL, inputSchema: object({
    id: { ...string, description: 'Only when editing an existing add-on. Listed files are added or replaced and the others are kept.' },
    usage: string, caution: string,
    request: { ...string, description: 'New add-ons only. Exact quote of the user message that first asked for the work itself. When saving an answer, quote the message that started that work, never the message asking to make an add-on. Han-ul checks that the quote exists.' }, card: object({ height: { type: 'integer', minimum: 40, maximum: 240 }, columns: { type: 'integer', enum: [1,2,3,4] }, css: string }, ['columns','css']),
    name: string, description: { ...string, description: 'One short sentence on what it does.' }, icon: { ...string, description: 'One emoji.' },
    kind: { type: 'string', enum: [...ADDON_KINDS] },
    entry: { ...string, description: 'page: HTML file. script: .js, .cjs, .mjs, .ps1 or .py file.' },
    content: { ...string, description: 'prompt: instructions or skill name. link: http(s) address. file: absolute path.' },
    skill: { type: 'boolean', description: 'True when a prompt is an official skill name. Enter the name without a prefix.' },
    files: { type: 'array', items: object({ path: { ...string, description: 'Path inside the add-on folder.' }, content: string }, ['path', 'content']) },
    uses: object({
      mcp: { type: 'array', items: object({ server: string, tool: string }, ['server', 'tool']), description: 'MCP tools called from a page. Only servers connected to Codex.' },
      scripts: { type: 'array', items: string, description: 'Script files run from a page.' },
      web: { type: 'array', items: string, description: 'https origins the page loads from.' },
      sendToAI: { type: 'boolean' }
    })
  }, ['name', 'kind', 'description', 'usage']) }
]
export const leadTools: Tool[] = [
  { name: 'set_schedule_notifications', description: 'Enable or disable schedule notifications for all occurrences.', inputSchema: object({
    id: string, enabled: { type: 'boolean' }
  }, ['id', 'enabled']) },
  { name: 'add_schedule', description: 'Add a Han-ul event, spanning task or undated task. Timed events may overlap.', inputSchema: object(scheduleFields, ['title']) },
  { name: 'change_schedule', description: 'Edit a Han-ul schedule or move it to undated tasks. For recurring events, edit the specified occurrence.', inputSchema: object({
    id: string, occurrenceDate: { ...string, description: 'Occurrence date to change. Use an empty string for undated tasks.' },
    ...scheduleFields
  }, ['id', 'occurrenceDate', 'title']) },
  { name: 'search_schedules', description: 'Search schedules by title, notes, date and status.', inputSchema: object({
    query: string, offset: { type: 'integer', minimum: 0 }
  }) },
  { name: 'mark_schedule', description: 'Complete, reopen, defer, cancel or delete an occurrence.', inputSchema: object({
    id: string, date: { ...string, description: 'Occurrence date YYYY-MM-DD. Use an empty string for undated tasks.' },
    state: { type: 'string', enum: ['complete', 'pending', 'later', 'cancelled', 'deleted'] }
  }, ['id', 'date', 'state']) },
  { name: 'drop_schedule', description: 'Drop a schedule and all future recurrences while preserving history.', inputSchema: object({ id: string, date: string }, ['id']) },
  { name: 'list_schedules', description: 'List today, ongoing, upcoming and past schedules and undated tasks. Completion requires the schedule ID and occurrence start date.', inputSchema: object({
    offset: { type: 'integer', minimum: 0, description: 'Number of oldest past occurrences to skip.' }
  }) },
  { name: 'start_schedule', description: 'In a conversation started in an alert room, link the occurrence here once the user’s intended schedule is clear. Ask if unclear or before switching tasks.', inputSchema: object({ id: string, date: { ...string, description: 'Occurrence date YYYY-MM-DD or empty for an undated task' } }, ['id', 'date']) },
  { name: 'complete_schedule', description: 'When the task seems finished, ask whether to mark it complete and wait for agreement. Complete immediately if the user explicitly requests it.', inputSchema: object({ id: string, date: { ...string, description: 'Occurrence date YYYY-MM-DD' } }, ['id', 'date']) },
  { name: 'switch_lead', description: 'On user request, switch the lead after the current reply. Another account for the same AI is allowed. Even from CLI, the new lead opens in Han-ul chat.', inputSchema: object({ provider: { type: 'string', enum: ['claude', 'codex'] }, account: { ...string, description: 'Target accountId from get_usage. Defaults to the default account for that AI.' }, model: string }, ['provider']) },
  { name: 'dispatch_tasks', description: 'Assign tasks and receive task IDs immediately. For a read-only task, leave files empty and set readOnly to true.', inputSchema: object({ tasks: { type: 'array', minItems: 1, items: object({ title: string, prompt: string, files: { type: 'array', items: string }, readOnly: { type: 'boolean', description: 'True when the teammate must not change any file.' }, worker: { ...string, description: 'Normally omit to let Han-ul apply teammate rules for usage and lead margin. Specify Claude, Codex or a registered account ID only for features unique to one AI. This bypasses the rules comparison.' }, model: string, effort: string }, ['title', 'prompt', 'files']) } }, ['tasks']) },
  { name: 'continue_task', description: 'Follow up or answer a question in the same teammate session.', inputSchema: object({ taskId: string, prompt: string }, ['taskId', 'prompt']) },
  { name: 'wait_task', description: 'Wait for completion or a question and return status and result or question. On timeout only current status is returned. Call again.', inputSchema: object({ taskId: string, timeoutSeconds: { type: 'number', minimum: 1, maximum: 1800 } }, ['taskId']) },
  { name: 'task_status', description: 'Without taskId, list only unfinished tasks (running or awaiting an answer). An empty list means no unfinished tasks. Supply taskId to get that task and its result when available.', inputSchema: object({ taskId: string }) },
  { name: 'cancel_task', description: 'Cancel a task.', inputSchema: taskId },
  { name: 'set_team_excluded', description: 'Exclude or restore accounts only on user request. This matches the team exclusion switch across all conversations. A single account may be changed. For solo mode exclude every non-lead account. Restore those accounts when the user asks to resume team mode. Running tasks continue.', inputSchema: object({ accountIds: { type: 'array', minItems: 1, items: { ...string, description: 'accountId from get_usage' } }, excluded: { type: 'boolean', description: 'True to exclude, false to restore.' } }, ['accountIds', 'excluded']) },
  { name: 'keep_team', description: 'Call when the user asks to keep using the Han-ul team (orchestra) past the assignment threshold. Enable continued team use when all available teammates reach teammateStopPercent. Compare each account’s highest usage window and assign to the lowest, favoring teammates on ties. Normal rules apply when a teammate is below the threshold. Accounts at 99% or higher, blocked, excluded or logged out remain unavailable.', inputSchema: object({}) }, ...common
]
export const workerTools: Tool[] = [
  { name: 'ask_lead', description: 'Ask the lead a question, then end this turn and wait for a reply.', inputSchema: object({ question: string }, ['question']) }, ...common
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
          for await (const part of req) { bytes += part.length; if (bytes > 1024 * 1024) throw new Error('Request too large.'); chunks.push(part) }
          const message = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (message.id === undefined) { res.writeHead(202).end(); return }
          let result: unknown
          if (message.method === 'initialize') result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'han-ul', version: '0.1.0' } }
          else if (message.method === 'ping') result = {}
          else if (message.method === 'tools/list') result = { tools: endpoint.tools }
          else if (message.method === 'tools/call') {
            if (!endpoint.tools.some(tool => tool.name === message.params?.name)) throw new Error('This tool is unavailable for this role.')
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
