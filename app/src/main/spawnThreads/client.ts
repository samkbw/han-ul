// Spawns CLI processes inside worker threads so the synchronous CreateProcess never blocks the main loop.
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { log } from '../log'
import { ensureHiddenConsole } from '../adapters/console'
import { type Launch, type Reply } from './relay'
import { SpawnServer } from './server'
import { SpawnPool, type HostFactory, type Transport } from './pool'
import { createLockBuffer, sharedLock } from './lock'

/** In-process transport: used only when a worker thread cannot start. */
function directTransport(receive: (message: Reply) => void, lock: SharedArrayBuffer): Transport {
  const server = new SpawnServer(message => queueMicrotask(() => receive(message)), sharedLock(lock))
  return { send: request => { void server.receive(request) }, close: async () => { await server.receive({ id: 0, type: 'shutdown' }) } }
}

export function threadFactory(script: string, execArgv?: string[], lock = createLockBuffer()): HostFactory {
  // One lock per pool: every thread of the pool (and the direct fallback) serializes CreateProcess on it.
  return async (receive, exited) => {
    const start = Date.now()
    let worker: Worker | undefined
    let ready = false
    try {
      worker = new Worker(script, { execArgv, stdout: false, stderr: false, workerData: { spawnLock: lock } })
      const threadId = worker.threadId
      let dead = false
      const exit = new Promise<void>(resolve => worker!.once('exit', code => {
        dead = true
        log.info('spawn-thread', `exit thread=${threadId} code=${code}`)
        if (ready) exited(new Error(`Spawn thread exited (${code})`))
        resolve()
      }))
      await new Promise<void>((resolve, reject) => {
        worker!.on('message', (message: Reply) => {
          if (message.type === 'ready') { ready = true; log.info('spawn-thread', `ready thread=${threadId} ${Date.now() - start}ms`); resolve(); return }
          receive(message)
        })
        worker!.on('error', error => { log.warn('spawn-thread', `error: ${String(error)}`); if (!ready) reject(error) })
        void exit.then(() => { if (!ready) reject(new Error('Spawn thread exited during startup')) })
      })
      return {
        send: request => { if (dead) throw new Error('Spawn thread is no longer running'); worker!.postMessage(request) },
        close: async () => { if (!dead) await worker!.terminate(); await exit }
      }
    } catch (error) {
      await worker?.terminate()
      log.warn('spawn-thread', `startup failed; using direct spawn in main: ${String(error)}`)
      return directTransport(receive, lock)
    }
  }
}

let pool: SpawnPool | undefined
function getPool(): SpawnPool {
  // AllocConsole is per process: do it once in main before any thread spawns so every child inherits it.
  ensureHiddenConsole()
  return pool ??= new SpawnPool(threadFactory(join(__dirname, 'spawn-thread.js')),
    message => log.info('adapter', message), message => log.warn('spawn-thread', message))
}
export function startSpawnThreads(): void { getPool().warm() }
export function spawnInThread(launch: Launch) { return getPool().spawn(launch) }
export async function stopSpawnThreads(): Promise<void> { await pool?.stop(); pool = undefined }
