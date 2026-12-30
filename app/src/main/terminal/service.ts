// 터미널 패널(셸)과 CLI 화면(리드 AI의 원래 프로그램)을 띄운다.
import { t } from '../../shared/i18n'
import { accountEnv } from '../adapters/process'
import type { McpServerConfig } from '../adapters/types'
import type { CliOpened, CliRequest, Conversation } from '../../shared/ipc-types'
import { defaultAccount, type Conversations } from '../conversation'
import type { DB } from '../store/db'
import { log, logOp } from '../log'
import { cliArgs, claudeHookSettings, hookState, resolveInteractiveCli, type CliState } from './cli'
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { parse } from 'smol-toml'
import type { Bridge } from '../bridge'
import { defaultShell, terminalEnv } from './shell'
import type { Terminals } from '.'

/** Reuse the CLI's command hook transport for the official SessionStart resume event. */
function codexResumeHook(args: string[]): void {
  const config = args.find(arg => arg.startsWith('hooks.UserPromptSubmit='))
  if (!config) return
  const { hooks } = parse(config) as { hooks: { UserPromptSubmit: { hooks: Record<string, string | number | boolean>[] }[] } }
  const commands = hooks.UserPromptSubmit[0].hooks.map(hook =>
    `{${Object.entries(hook).map(([field, value]) => `${field}=${JSON.stringify(value)}`).join(',')}}`)
  args.unshift('-c', `hooks.SessionStart=[{matcher="resume",hooks=[${commands.join(',')}]}]`)
}

export class TerminalService {
  /** CLI 답 상태(공식 훅으로만 안다). 훅이 없거나 아직 안 왔으면 unknown → 화면은 끄기 선택을 보인다. */
  private states = new Map<string, CliState>()
  // 터미널 번호가 나오기 전부터 종료 이벤트까지 계정별로 추적한다.
  private cliAccounts = new Map<Promise<CliOpened>, string>()

  async closeAccount(accountId: string): Promise<void> {
    const closing = []
    for (const [opening, id] of this.cliAccounts) {
      if (id !== accountId) continue
      // 열기 실패는 openCli 호출자에게 전달되며 닫을 프로세스가 없다.
      closing.push(opening.then(cli => this.terminals.close(cli.terminalId), () => undefined))
    }
    await Promise.all(closing)
  }
  constructor(private db: DB, private terminals: Terminals, private conversations: Conversations, private userData: string, private rootOf: (projectId: string) => string,
    private bridge?: Bridge, private sessionChanged: (terminalId: string, conversation: Conversation) => void = () => undefined,
    private activityChanged: (conversationId: string, terminalId: string, running: boolean, unread: boolean) => void = () => undefined) {}

  cliState(terminalId: string): CliState { return this.states.get(terminalId) ?? 'unknown' }

  openShell(projectId: string, cols?: number, rows?: number, owner?: number): { terminalId: string } {
    const cwd = this.rootOf(projectId)
    const shell = defaultShell()
    return { terminalId: this.terminals.open({ ...shell, cwd, env: terminalEnv(process.env), label: 'shell', cols, rows, owner }) }
  }

  async openCli(request: CliRequest, cols?: number, rows?: number, owner?: number): Promise<CliOpened> {
    if (!request || (request.mode !== 'resume' && request.mode !== 'new')) throw new Error(t('main:cliMode'))
    if (request.provider !== 'claude' && request.provider !== 'codex') throw new Error(t('ai:chooseAI'))
    const conversationId = typeof request.conversationId === 'string' ? request.conversationId : undefined
    if (request.mode === 'resume' && !conversationId) throw new Error(t('main:noResume'))
    // 대화에 연결된 CLI는 그 대화 리드의 AI로 열린다(요청의 provider가 아님).
    const account = conversationId ? this.conversations.leadAccount(conversationId) : defaultAccount(this.db, request.provider)
    if (!account) throw new Error(t('main:noLead'))
    const opening: Promise<CliOpened> = logOp('terminal', `cli open ${account.provider} ${request.mode} ${conversationId ?? 'draft'}`, async () => {
      let cwd: string, resumeId: string | undefined, servers: McpServerConfig[] = [], instructionsFile: string | undefined
      let handoff = '', linked: string | undefined
      const stateKey = { id: '' }
      if (request.mode === 'resume') {
        const target = await this.conversations.enterCli(conversationId!, () => this.terminals.close(stateKey.id))
        cwd = target.cwd; resumeId = target.resumeId; servers = [target.server]; instructionsFile = target.instructionsFile
        linked = target.route; handoff = target.handoff
      } else {
        cwd = this.rootOf(request.projectId)
        if (conversationId) servers = [await this.conversations.teamServer(conversationId)]
      }
      const provider = account.provider
      // 이어 열 세션이 아직 공식 기록이 없어 새 세션으로 연 경우: 세션 번호는 CLI의 공식 훅(session_id)으로 받아 대화에 저장한다
      if (linked && !resumeId) log.info('terminal', `cli ${provider} for ${linked} opens a new session; its id comes from the first hook`)
      let hookUrl: string | undefined, settingsFile: string | undefined
      const cleanupHook = () => {
        if (hookUrl) this.bridge?.revokeHook(hookUrl)
        if (settingsFile) {
          try { unlinkSync(settingsFile) }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('terminal', `cli hook settings cleanup: ${String(error)}`)
          }
        }
        if (stateKey.id) this.states.delete(stateKey.id)
        stateKey.id = ''
      }
      if (this.bridge) {
        try {
          // Codex hooks run async, so a turn's start can arrive after its end: ignore it by turn_id.
          const endedTurns = new Set<string>()
          let reportedSession: string | undefined
          hookUrl = await this.bridge.hookUrl(body => {
            const terminalId = stateKey.id
            if (!terminalId) return
            const event = body?.hook_event_name
            const next = hookState(event, provider)
            const sessionStart = event === 'SessionStart'
            if (!next && !sessionStart) return
            const turn = typeof body?.turn_id === 'string' ? body.turn_id : undefined
            const ended = !!turn && endedTurns.has(turn)
            if (turn && next === 'idle') endedTurns.add(turn)
            const late = next === 'busy' && ended
            log.info('terminal', `cli hook ${terminalId} ${event} turn=${turn ?? '-'}${late ? ' ignored (turn already ended)' : ''}`)
            if (late) return
            const sessionId = typeof body?.session_id === 'string' ? body.session_id : ''
            // 이전 세션에서 늦게 도착한 Stop은 현재 CLI 연결을 되돌리지 않는다.
            if (next === 'idle' && sessionId && reportedSession && sessionId !== reportedSession) return
            const previousState = this.cliState(terminalId)
            if (next) this.states.set(terminalId, next)
            else this.states.delete(terminalId)
            const route = linked
            if (!route) return
            const previousId = this.conversations.currentId(route)
            const resumed = sessionStart && (provider === 'codex' || body.source === 'resume')
            const attach = sessionId ? this.conversations.cliSession(route, sessionId, resumed, event === 'Stop') : Promise.resolve(undefined)
            if (sessionId) reportedSession = sessionId
            // cliSession moves the runtime route before waiting for the old process to close.
            const conversationId = this.conversations.currentId(route)
            const moved = previousId !== conversationId
            if (moved && previousState === 'busy') this.activityChanged(previousId, terminalId, false, false)
            const completed = next === 'idle' && event !== 'Interrupt' && (turn ? !ended : previousState !== 'idle')
            if (next || previousState === 'busy') this.activityChanged(conversationId, terminalId, next === 'busy', completed)
            void attach.then(conversation => {
              if (stateKey.id !== terminalId) return
              if (conversation && this.conversations.currentId(route) === conversation.id) this.sessionChanged(terminalId, conversation)
              if (next === 'idle') return this.conversations.cliTurnEnded(route, () => this.terminals.close(terminalId))
            }).catch(error => log.warn('terminal', `cli session ${terminalId}: ${String(error)}`))
          })
          if (provider === 'claude') {
            const dir = path.join(this.userData, 'cli-settings'); mkdirSync(dir, { recursive: true })
            settingsFile = path.join(dir, `${randomUUID()}.json`)
            const { hooks } = claudeHookSettings(hookUrl) as { hooks: Record<string, unknown> }
            writeFileSync(settingsFile, JSON.stringify({ hooks: { ...hooks, SessionStart: hooks.UserPromptSubmit } }), 'utf8')
          }
        } catch (e) {
          log.warn('terminal', `cli hook unavailable: ${String(e)}`)
          cleanupHook()
          hookUrl = undefined; settingsFile = undefined
        }
      }
      try {
        const codexHooks = provider === 'codex' && !!hookUrl
        const args = cliArgs({ provider, resumeId, servers, pluginBase: this.userData, instructionsFile, settingsFile, codexHooks })
        if (codexHooks && linked) codexResumeHook(args)
        if (provider === 'codex' && handoff) args.unshift('-c', `developer_instructions=${JSON.stringify(handoff)}`)
        const env = terminalEnv(accountEnv(account))
        if (codexHooks) {
          env.HANUL_CODEX_HOOK_URL = hookUrl
          env.HANUL_CODEX_HOOK_EXE = process.execPath
          env.HANUL_CODEX_HOOK_SCRIPT = path.join(__dirname, 'codex-hook.js')
        }
        const launch = resolveInteractiveCli(provider, args, env)
        const terminalId = this.terminals.open({ file: launch.executable, args: launch.args, env: launch.env, cwd, label: `cli ${provider}`, cols, rows, owner,
          onExit: () => {
            this.cliAccounts.delete(opening)
            if (linked && this.cliState(stateKey.id) === 'busy') this.activityChanged(this.conversations.currentId(linked), stateKey.id, false, false)
            cleanupHook()
            if (linked) this.conversations.leaveCli(linked, true)
          } })
        stateKey.id = terminalId
        return { terminalId, provider, mode: request.mode, ...(conversationId ? { conversationId: this.conversations.currentId(linked ?? conversationId) } : {}), bridge: servers.length > 0 }
      } catch (e) {
        cleanupHook()
        if (linked) this.conversations.leaveCli(linked, true)
        throw e
      }
    })
    this.cliAccounts.set(opening, account.id)
    try { return await opening }
    catch (error) { this.cliAccounts.delete(opening); throw error }
  }
}
