import { t } from '../../shared/i18n'
import path from 'node:path'
import { lstat, readdir } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'
import { watch } from 'chokidar'
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk'
import type { Account } from '../adapters/types'
import { existingSdk } from '../sdk/location'
import { errMsg, log, logOp } from '../log'
import { mapClaudeMessages } from './index'
import type { Message } from '../../shared/ipc-types'

type Read = (offset: number) => Promise<SessionMessage[]>

/** VS Code sends the frame count and last UUID. Read one frame of overlap to validate that cursor. */
export async function extendSubagentFrames(previous: SessionMessage[], read: Read): Promise<SessionMessage[]> {
  if (!previous.length) return read(0)
  const next = await read(previous.length - 1)
  if (next[0]?.uuid !== previous.at(-1)?.uuid) return read(0)
  return next.length === 1 ? previous : [...previous, ...next.slice(1)]
}

// An isolated environment keeps CLAUDE_CONFIG_DIR account-specific, as in the session reader.
const reader = new URL('data:text/javascript,' + encodeURIComponent(`
  import { parentPort, workerData } from 'node:worker_threads'
  const { sdkUrl, sessionId, agentId, cwd, offset } = workerData
  try {
    const { getSubagentMessages, importSessionToStore } = await import(sdkUrl)
    const frames = await getSubagentMessages(sessionId, agentId, { dir: cwd, offset })
    // SessionMessage omits structured results. Only restore matching UUIDs in this agent's SDK export.
    const wanted = new Map(frames.filter(frame => frame.type === 'user' && Array.isArray(frame.message?.content) &&
      frame.message.content.some(block => block?.type === 'tool_result')).map(frame => [frame.uuid, frame]))
    if (wanted.size && typeof importSessionToStore === 'function') {
      await importSessionToStore(sessionId, {
        async load() { return [] },
        async append(key, batch) {
          if (key.subpath !== 'subagents/agent-' + agentId) return
          for (const record of batch) {
            const frame = wanted.get(record.uuid)
            const result = record.toolUseResult ?? record.tool_use_result
            if (frame && result !== undefined) frame.tool_use_result = result
          }
        }
      }, { dir: cwd, includeSubagents: true })
    }
    parentPort.postMessage({ frames })
  } catch (error) {
    parentPort.postMessage({ error: String(error) })
  }
`))

function readFrames(account: Account, cwd: string, sessionId: string, agentId: string, offset: number): Promise<SessionMessage[]> {
  const sdkUrl = existingSdk()
  if (!sdkUrl) throw new Error(t('ai:sdkMissing'))
  return new Promise((resolve, reject) => {
    const worker = new Worker(reader, {
      env: { ...process.env, CLAUDE_CONFIG_DIR: account.home },
      workerData: { sdkUrl, cwd, sessionId, agentId, offset }
    })
    const timeout = setTimeout(() => {
      reject(new Error(t('ai:subagentTimeout')))
      void worker.terminate()
    }, 30_000)
    worker.once('error', reject)
    worker.once('exit', () => { clearTimeout(timeout); reject(new Error(t('ai:readerStopped'))) })
    worker.once('message', (result: { frames: SessionMessage[]; error?: string }) => {
      if (result.error) reject(new Error(result.error))
      else resolve(result.frames)
    })
  })
}

type Update = { messages: Message[] } | { error: string }

export function watchCodexSubagentTranscript(read: () => Promise<Message[]>, live: boolean, send: (update: Update) => void): () => void {
  let open = true
  let timer: ReturnType<typeof setTimeout> | undefined
  let previous = ''
  async function refresh() {
    try {
      const messages = await read()
      const serialized = JSON.stringify(messages)
      if (open && serialized !== previous) send({ messages })
      previous = serialized
    } catch (error) {
      const message = errMsg(error)
      if (open && message !== previous) send({ error: message })
      previous = message
    } finally {
      if (open && live) timer = setTimeout(refresh, 1000)
    }
  }
  void refresh()
  return () => { open = false; clearTimeout(timer) }
}

async function checkSessionDirectories(root: string, sessionId: string) {
  async function info(file: string) {
    const stats = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
    })
    if (stats?.isSymbolicLink()) throw new Error(t('ai:linkedFolder'))
    return stats
  }
  if (!(await info(root))?.isDirectory()) return
  for (const project of await readdir(root, { withFileTypes: true })) {
    const directory = path.join(root, project.name)
    if (project.isSymbolicLink() && await lstat(path.join(directory, sessionId)).catch(() => undefined)) await info(directory)
    if (!project.isDirectory()) continue
    const session = path.join(directory, sessionId)
    if ((await info(session))?.isDirectory()) await info(path.join(session, 'subagents'))
  }
}

export function watchSubagentTranscript(
  account: Account, cwd: string, sessionId: string, agentId: string, live: boolean, send: (update: Update) => void
): () => void {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId) || !/^[A-Za-z0-9_-]{1,128}$/.test(agentId))
    throw new Error(t('ai:subagentId'))
  let open = true
  let reading = false
  let dirty = false
  let frames: SessionMessage[] = []
  let first = true
  const root = path.resolve(account.home, 'projects')
  async function refresh() {
    if (!open) return
    dirty = true
    if (reading) return
    reading = true
    try {
      while (open && dirty) {
        dirty = false
        try {
          const next = await logOp('transcript', `subagent ${sessionId}/${agentId}`, async () => {
            await checkSessionDirectories(root, sessionId)
            return extendSubagentFrames(frames, offset => readFrames(account, cwd, sessionId, agentId, offset))
          })
          if (!open) break
          if (first || frames !== next) {
            frames = next
            const records = frames.map(frame => ({ ...frame, parent_tool_use_id: null, parent_agent_id: null }))
            send({ messages: mapClaudeMessages(records, account.id, cwd) })
          }
          first = false
        } catch (error) {
          first = true
          if (open) send({ error: errMsg(error) })
        }
      }
    } finally { reading = false }
  }
  if (!live) {
    void refresh()
    return () => { open = false }
  }

  // Same event-driven watcher as the project view. Watch for creation as well as writes,
  // so opening the row before Claude creates subagents/ still picks up its first frames.
  const watcher = watch(root, {
    followSymlinks: false,
    ignored: (file, stats) => {
      const relative = path.relative(root, file)
      if (!relative) return false
      const parts = relative.split(path.sep)
      if (parts[0] === '..' || path.isAbsolute(relative) || stats?.isSymbolicLink()) return true
      if (parts.length === 1) return !!stats && !stats.isDirectory()
      if (parts[1] !== sessionId || (parts.length > 2 && parts[2] !== 'subagents')) return true
      return !!stats && !stats.isDirectory() && parts.at(-1) !== `agent-${agentId}.jsonl`
    }
  })
  watcher.on('ready', refresh)
  watcher.on('all', (_event, file) => {
    if (path.basename(file) === `agent-${agentId}.jsonl`) void refresh()
  })
  watcher.on('error', error => {
    log.warn('transcript', `subagent watch ${sessionId}/${agentId}: ${errMsg(error)}`)
    if (open) send({ error: errMsg(error) })
  })
  return () => { open = false; void watcher.close() }
}
