import { t } from '../../shared/i18n'
// Codex 워커 세션: 턴마다 공식 `codex exec --json`(첫 턴) / `codex exec resume <id> --json`(다음 턴·재시작 뒤)을 실행한다.
// 공식 대조(2026-12-15): openai/codex codex-rs/app-server/src/lib.rs:467·codex-rs/cli/src/main.rs:1370 — app-server(stdio)는 출처를 SessionSource::VSCode로 고정한다(바꾸는 옵션 없음).
// app-server(stdio)는 모든 스레드를 source 'vscode'로 남겨 워커가 세션 목록에 섞이므로, 워커는 source 'exec'가 되는 exec로 돌린다.
// 허용 창 없음(--dangerously-bypass-approvals-and-sandbox, 사용자 결정): onPermission은 불리지 않고 권한 모드는 바꿀 수 없다.
import { codexMcpArgs } from './mcpArgs'
import { fileChangeList } from './types'
import { log } from '../log'
import { RelayChild } from '../spawnThreads/relay'
import { aiError, EventQueue, killChild, lines, type SpawnCli } from './process'
import type { AiEvent, OpenOptions, Session } from './types'
import { codexSubagentEvents, type CodexSubagents } from './subagent'

/** 첫 턴(resumeId 없음)·이어 하기 공통 인자. 지시는 stdin('-')으로 준다 */
export function codexExecArgs(opts: { resumeId?: string; model?: string; effort?: string; instructions?: string; mcpServers?: OpenOptions['mcpServers']; reviewOnly?: boolean; imagePaths?: string[] }): string[] {
  return [
    'exec', ...(opts.resumeId ? ['resume', opts.resumeId] : []),
    '--json', '--skip-git-repo-check',
    ...(opts.reviewOnly ? ['--sandbox', 'read-only', '--ephemeral', '--ignore-user-config', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"'] : ['--dangerously-bypass-approvals-and-sandbox']),
    ...(opts.model && opts.model !== 'default' ? ['-m', opts.model] : []),
    ...(opts.effort && opts.effort !== 'default' ? ['-c', `model_reasoning_effort=${JSON.stringify(opts.effort)}`] : []),
    ...(opts.instructions ? ['-c', `developer_instructions=${JSON.stringify(opts.instructions)}`] : []),
    ...codexMcpArgs(opts.mcpServers),
    ...(opts.imagePaths ?? []).map(file => `--image=${file}`),
    '-'
  ]
}

export type ExecTurn = { threadId?: string; text: string; run: number; finished: boolean }

/** `codex exec --json` 한 줄(공식 이벤트) → 한울 이벤트. 상태(turn)를 갱신한다. 매핑은 여기 한 곳에만 둔다 */
export function codexExecEvents(m: any, turn: ExecTurn): AiEvent[] {
  const item = m?.item
  const id = (raw: unknown) => `${turn.threadId ?? 'exec'}:${turn.run}:${String(raw ?? '')}`
  switch (m?.type) {
    case 'thread.started': if (typeof m.thread_id === 'string') turn.threadId = m.thread_id; return []
    case 'turn.completed':
      turn.finished = true
      if (m.usage) log.info('codex-exec', `usage input=${m.usage.input_tokens} cached=${m.usage.cached_input_tokens} output=${m.usage.output_tokens}`)
      return [{ t: 'done', text: turn.text }]
    case 'turn.failed': turn.finished = true; return [aiError(m.error?.message ?? 'Codex turn failed')]
    // 재시도 알림(Reconnecting…)도 오므로 턴을 끝내지 않는다. 끝은 turn.failed·프로세스 종료가 정한다
    case 'error':
      log.warn('codex-exec', `error event: ${m.message}`)
      return typeof m.message === 'string' && m.message ? [{ t: 'notice', kind: 'error', label: m.message, text: '' }] : []
    case 'item.started': case 'item.updated': case 'item.completed': {
      if (!item || typeof item !== 'object') return []
      const done = m.type === 'item.completed'
      switch (item.type) {
        case 'agent_message': {
          if (!done || typeof item.text !== 'string' || !item.text) return []
          turn.text += (turn.text ? '\n' : '') + item.text
          return [{ t: 'text', id: id(item.id), delta: item.text }, { t: 'reply', id: id(item.id), text: item.text }]
        }
        case 'reasoning': return done && typeof item.text === 'string' && item.text ? [{ t: 'thinking', delta: item.text, section: true }] : []
        // 경고 항목(모델 바뀜 등): 답이 아니므로 기록만
        case 'error': log.warn('codex-exec', `item error: ${item.message}`); return []
        case 'sleep': case 'entered_review_mode': case 'exited_review_mode': case 'function_call_output': return []
        case 'context_compaction': return done ? [{ t: 'notice', kind: 'thread/compacted', label: t('ai:compact'), text: '' }] : []
        default: {
          if (m.type === 'item.updated') return []
          const out: AiEvent[] = []
          if (done && item.type === 'file_change' && item.status === 'completed') for (const f of fileChangeList(item.changes)) out.push({ t: 'file', ...f })
          out.push({ t: 'tool', id: id(item.id), name: item.command ?? item.tool ?? item.type ?? t('ai:task'), ...(item.server ? { server: item.server } : {}),
            phase: done ? 'end' : 'start', ok: item.status !== 'failed' && item.status !== 'declined' })
          return out
        }
      }
    }
    default: log.debug('codex-exec', `skip ${m?.type}`); return []
  }
}

const cleanupGraceMs = 250
const cleanupTimeoutMs = 2000
const controls = new WeakMap<Session, { processPending: () => boolean; terminal: () => boolean; waitingForChildren: () => boolean }>()
export function codexExecControl(session?: Session) { return session && controls.get(session) }

export function openCodexExecWorker(spawnFn: SpawnCli, opts: OpenOptions): Session {
  let active: { stop: () => Promise<void> } | undefined
  let terminal = false
  let waitingForChildren = false
  let model = opts.model, effort = opts.effort
  let runs = 0
  const subagents: CodexSubagents = new Map()
  let subagentsChanged = () => {}
  const session: Session = {
    sessionId: opts.resumeId ?? '',
    ready: Promise.resolve(),
    subagents() { return new Map([...subagents].map(([id, agent]) => [id, agent.state])) },
    onSubagents(h) { subagentsChanged = h },
    onPermission() { /* 허용 창 없음: exec는 승인 없이 실행한다 */ },
    async setPermissionMode(mode) {
      log.info('codex-exec', `permission mode ${mode || 'default'} ignored for exec worker ${session.sessionId || '(new)'} (runs without approvals)`)
      return { mode: '', modes: [] }
    },
    async *send(prompt, sendOpts) {
      if (active) throw new Error(t('ai:codexPending'))
      terminal = false
      waitingForChildren = false
      if (sendOpts?.model !== undefined) model = sendOpts.model
      if (sendOpts?.effort !== undefined) effort = sendOpts.effort
      const queue = new EventQueue()
      const turn: ExecTurn = { threadId: session.sessionId || undefined, text: '', run: ++runs, finished: false }
      subagents.clear()
      const seen = new Set<string>()
      const waitingForSubagents = () => [...subagents.values()].some(agent => agent.state === 'started')
      const resumeId = session.sessionId || undefined
      const args = codexExecArgs({ ...opts, resumeId, model, effort, imagePaths: sendOpts?.images?.map(image => image.path) })
      const start = Date.now()
      log.info('codex-exec', `start ${resumeId ? `resume ${resumeId}` : 'new thread'} run=${turn.run} model=${model ?? 'default'} effort=${effort ?? 'default'} instructions=${opts.instructions.length} chars`)
      const proc = spawnFn('codex', args, opts.acc, opts.cwd)
      let settled = false, exited = false
      let grace: ReturnType<typeof setTimeout> | undefined
      let cleanup: Promise<void> | undefined
      let confirmExit!: () => void
      const exit = new Promise<void>(resolve => { confirmExit = resolve })
      const release = () => {
        clearTimeout(grace)
        if (active === processRun) active = undefined
        confirmExit()
      }
      const settle = (outcome: 'done' | 'error' | 'cancelled') => {
        settled = true
        terminal = outcome !== 'cancelled'
        let interrupted = false
        for (const [id, agent] of subagents) {
          if (agent.state !== 'started') continue
          agent.state = 'interrupted'
          queue.push({ t: 'subagent', id, ...agent })
          log.info('codex-exec', `subagent interrupted ${id} (${outcome})`)
          interrupted = true
        }
        if (interrupted) subagentsChanged()
        queue.end()
        log.info('codex-exec', `${outcome} thread=${session.sessionId} run=${turn.run} elapsed=${Date.now() - start}ms`)
        if (exited) release()
        else if (outcome !== 'cancelled') {
          grace = setTimeout(() => { void processRun.stop().catch(e => log.warn('codex-exec', String(e))) }, cleanupGraceMs)
          grace.unref()
        }
      }
      const processRun = active = {
        stop() {
          if (!settled) {
            queue.push({ t: 'done', text: turn.text })
            settle('cancelled')
          }
          if (exited) return Promise.resolve()
          if (cleanup) return cleanup
          clearTimeout(grace)
          log.info('codex-exec', `terminate thread=${session.sessionId} run=${turn.run}`)
          let timeout: ReturnType<typeof setTimeout>
          const deadline = new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error(`Codex exec process exit was not confirmed (run=${turn.run})`)), cleanupTimeoutMs)
          })
          // The relay's kill acknowledgement does not confirm process exit.
          cleanup = Promise.race([exit, deadline]).finally(() => clearTimeout(timeout))
          const kill = async () => { if (proc instanceof RelayChild) proc.kill(); else await killChild(proc) }
          void kill().catch(e => log.warn('codex-exec', `kill run=${turn.run}: ${String(e)}`))
          return cleanup
        }
      }
      let stderr = ''
      proc.stderr.on('data', d => { stderr = (stderr + String(d)).slice(-2000) })
      let heldDone: Extract<AiEvent, { t: 'done' }> | undefined
      const complete = (event: Extract<AiEvent, { t: 'done' }>) => {
        queue.push(event)
        settle('done')
      }
      lines(proc, m => {
        if (settled) return
        if (['item.started', 'item.updated', 'item.completed'].includes(m.type) &&
          m.item?.type === 'collab_tool_call' && m.item.agents_states && typeof m.item.agents_states === 'object') {
          // 공식 대조(2026-12-15): Codex exec 0.172.0 exec_events.rs:257 — collab_tool_call.agents_states의 자식 스레드별 상태를 쓴다.
          const agentsStates = Object.fromEntries(Object.entries<any>(m.item.agents_states).map(([id, agent]) =>
            [id, { status: agent?.status === 'pending_init' ? 'pendingInit' : agent?.status }]))
          const changes = codexSubagentEvents({ type: 'collabAgentToolCall', agentsStates }, subagents, seen)
          for (const event of changes) {
            queue.push(event)
            log.info('codex-exec', `subagent ${event.state} ${event.id}`)
          }
          if (changes.length) subagentsChanged()
          if (heldDone && !waitingForSubagents()) {
            log.info('codex-exec', 'background wait ended (subagents finished)')
            complete(heldDone)
            return
          }
        }
        if (turn.finished) return
        const events = codexExecEvents(m, turn)
        if (turn.threadId && session.sessionId !== turn.threadId) { session.sessionId = turn.threadId; log.info('codex-exec', `thread ${turn.threadId}`) }
        for (const e of events) {
          if (e.t === 'done') {
            if (waitingForSubagents()) {
              heldDone = e
              waitingForChildren = true
              log.info('codex-exec', 'background wait started (subagents running)')
              subagentsChanged()
            } else complete(e)
          } else {
            queue.push(e)
            if (turn.finished) settle('error')
          }
        }
      })
      const fail = (message: string) => {
        if (settled) return
        log.error('codex-exec', message)
        queue.push(aiError(message))
        settle('error')
      }
      const failOnExit = (code: number | null) => {
        if (settled) return
        if (heldDone && exited) {
          log.info('codex-exec', 'background wait ended (process exit)')
          complete(heldDone)
        } else fail(stderr.trim().split(/\r?\n/).slice(-3).join('\n') || `Codex exec exited (${code})`)
      }
      proc.on('error', e => fail(e.message))
      proc.once('exit', (code, signal) => {
        // A relay transport failure synthesizes exit/close with both values null.
        exited = code != null || signal != null
        if (exited && settled) release()
        else if (exited) {
          // Allow buffered lines to arrive, even if the relay never closes its streams.
          grace = setTimeout(() => failOnExit(code), cleanupGraceMs)
        }
      })
      proc.once('close', (code, signal) => {
        exited ||= code != null || signal != null || !proc.pid
        failOnExit(code)
        if (exited) release()
      })
      proc.stdin.end(prompt)
      yield* queue.read()
    },
    async cancel() { await active?.stop() },
    async close() { await active?.stop() }
  }
  controls.set(session, { processPending: () => !!active, terminal: () => terminal, waitingForChildren: () => waitingForChildren })
  return session
}
