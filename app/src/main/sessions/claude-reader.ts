import { initI18n, i18n, t } from '../../shared/i18n'
import type { ActiveLanguage } from '../../shared/i18n/packTypes'
// Each request has its own environment; SDK account configuration never touches the main process.
// Runs as a worker thread (own env copy; no new process, so the main loop is never blocked) or, as a fallback, a forked process.
import { parentPort, workerData } from 'node:worker_threads'
import { mergeClaudeLists } from './list'
import { withLocalCommands } from '../transcript/local-command'
import { withCompactHistory } from '../transcript/compactHistory'
import { forkPoint } from './fork'
import { localSdk } from '../sdk/location'

export type Request = { language?: ActiveLanguage; action: 'list' | 'info' | 'read' | 'tag' | 'archive' | 'unarchive' | 'rename' | 'fork'; cwd: string; sessionId?: string; tag?: string; title?: string; messageId?: string; sdkUrl?: string }
export async function handle(request: Request, reply: (message: { data?: unknown; error?: string; code?: string }) => void,
  load: () => Promise<typeof import('@anthropic-ai/claude-agent-sdk')> = () => import(/* @vite-ignore */ request.sdkUrl ?? localSdk())): Promise<void> {
  try {
    const sdk = await load()
    if (!i18n.isInitialized) await initI18n(request.language?.code ?? 'ko', request.language?.packs)
    const need = (name: string) => { if (typeof (sdk as any)[name] !== 'function') throw Object.assign(new Error(name === 'listSessions' ? t('ai:listUnsupported') : t('ai:unsupportedMethod', { name: name })), { code: 'UNSUPPORTED_METHOD' }) }
    let data: unknown
    if (request.action === 'list') {
      need('listSessions')
      // 터미널 /resume과 같은 목록 + 한울 리드 표시(tag)가 붙은 세션
      const [visible, programmatic] = await Promise.all([
        sdk.listSessions({ dir: request.cwd, includeProgrammatic: false }),
        sdk.listSessions({ dir: request.cwd, includeProgrammatic: true })
      ])
      data = mergeClaudeLists(visible, programmatic, true)
    } else if (request.action === 'info') {
      need('getSessionInfo')
      data = await sdk.getSessionInfo(request.sessionId!, { dir: request.cwd })
    } else if (request.action === 'read') {
      const messages = await sdk.getSessionMessages(request.sessionId!, { dir: request.cwd, includeSystemMessages: true })
      const records: unknown[] = []
      // Use the official transcript export: the message API drops local-command output.
      if (messages.length && typeof sdk.importSessionToStore === 'function') await sdk.importSessionToStore(request.sessionId!, {
        async load() { return [] },
        async append(key, batch) { if (!key.subpath) records.push(...batch) }
      }, { dir: request.cwd, includeSubagents: false })
      const full = withCompactHistory(messages, records)
      if (full.length > messages.length) console.info(`[read] compact history +${full.length - messages.length} earlier`)
      data = withLocalCommands(full, records)
    }
    else if (request.action === 'fork') {
      // 대화 되돌리기: 그 사용자 메시지 바로 앞까지를 공식 forkSession으로 새 세션에 남긴다(VS Code 확장과 같음)
      need('getSessionMessages'); need('forkSession')
      const point = forkPoint(await sdk.getSessionMessages(request.sessionId!, { dir: request.cwd }) as any[], request.messageId!)
      if (point === null) throw new Error(t('ai:rewindMissing'))
      data = point === undefined ? { sessionId: null } : { sessionId: (await sdk.forkSession(request.sessionId!, { dir: request.cwd, upToMessageId: point })).sessionId }
    }
    else if (request.action === 'tag') { need('tagSession'); await sdk.tagSession(request.sessionId!, request.tag ?? null, { dir: request.cwd }); data = [] }
    else if (request.action === 'archive') { need('archiveSession'); await sdk.archiveSession(request.sessionId!, { dir: request.cwd }); data = [] }
    else if (request.action === 'unarchive') { need('unarchiveSession'); await sdk.unarchiveSession(request.sessionId!, { dir: request.cwd }); data = [] }
    else { need('renameSession'); await sdk.renameSession(request.sessionId!, request.title!, { dir: request.cwd }); data = [] }
    reply({ data })
  } catch (error) {
    reply({ error: String(error), code: (error as NodeJS.ErrnoException)?.code })
  }
}
if (parentPort) void handle(workerData as Request, message => parentPort!.postMessage(message))
else if (process.send) process.once('message', (request: Request) => void handle(request, message => process.send!(message, () => process.disconnect())))
