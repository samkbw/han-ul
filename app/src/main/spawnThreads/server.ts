import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { hiddenConsoleOptions } from '../adapters/console'
import { resolveCli } from './resolve'
import type { Launch, Request, Reply } from './relay'
import type { SpawnLock } from './lock'

// A successful tree-kill request is separate from the child's exit notification.
export async function requestTreeKill(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform !== 'win32' || !child.pid) {
    if (!child.kill(signal)) throw new Error('Process termination request failed')
    return
  }
  await new Promise<void>((resolve, reject) => {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    killer.once('error', reject)
    killer.once('exit', (code, signal) => {
      if (code === 0 || child.exitCode !== null || child.signalCode !== null) resolve()
      else reject(new Error(`taskkill failed (${code ?? signal})`))
    })
  })
}

export class SpawnServer {
  private children = new Map<number, ChildProcessWithoutNullStreams>()
  private confirmingKills = new Set<number>()
  constructor(private send: (message: Reply) => void, private serialize: SpawnLock = run => run()) {}
  async receive(message: Request): Promise<void> {
    const { id, type } = message
    if (type === 'shutdown') {
      await Promise.all([...this.children].map(async ([id, child]) => {
        // An exec stop already requested tree termination. Shutdown must not wait for an absent exit.
        if (this.confirmingKills.has(id)) return
        const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
        await this.kill(child)
        await closed
      }))
      this.send({ id, type: 'stopped' })
      return
    }
    if (type === 'spawn') { this.launch(id, message.launch); return }
    const child = this.children.get(id)
    if (!child) {
      if (type === 'kill') this.send({ id, type: 'killed' })
      if (type === 'write' || type === 'end') this.send({ id, type: 'ack', seq: message.seq, error: 'Process closed', code: 'EPIPE' })
      return
    }
    if (type === 'write' || type === 'end') {
      const ack = (error?: Error | null) => this.send({ id, type: 'ack', seq: message.seq, error: error?.message, code: (error as NodeJS.ErrnoException)?.code })
      if (type === 'write') child.stdin.write(Buffer.from(message.data, 'base64'), ack)
      else child.stdin.end(ack)
    } else if (type === 'kill') {
      try {
        if (message.confirm) {
          this.confirmingKills.add(id)
          await requestTreeKill(child, message.signal)
        } else await this.kill(child, message.signal)
        this.send({ id, type: 'killed' })
      } catch (error) {
        this.send({ id, type: 'killed', error: String(error) })
      }
    }
    else if (type === 'pause' || type === 'resume') {
      const stream = message.stream === 'stdout' ? child.stdout : child.stderr
      if (type === 'pause') stream.pause(); else stream.resume()
    }
  }
  private launch(id: number, launch: Launch): void {
    const start = Date.now()
    try {
      const { executable, args, env } = resolveCli(launch.bin, launch.args, launch.env)
      const child = this.serialize(() => spawn(executable, args, hiddenConsoleOptions({ cwd: launch.cwd, env, stdio: 'pipe' })) as ChildProcessWithoutNullStreams)
      this.children.set(id, child)
      this.send({ id, type: 'launched', duration: Date.now() - start, executable })
      child.once('spawn', () => this.send({ id, type: 'spawn', pid: child.pid }))
      child.once('error', (error: NodeJS.ErrnoException) => this.send({ id, type: 'error', error: error.message, code: error.code }))
      child.once('exit', (code, signal) => this.send({ id, type: 'exit', code, signal }))
      child.once('close', (code, signal) => {
        this.children.delete(id)
        this.confirmingKills.delete(id)
        this.send({ id, type: 'close', code, signal })
      })
      child.stdin.on('error', (error: NodeJS.ErrnoException) => this.send({ id, type: 'stdinError', error: error.message, code: error.code }))
      for (const stream of ['stdout', 'stderr'] as const) {
        child[stream].on('data', (data: Buffer) => this.send({ id, type: 'data', stream, data: data.toString('base64') }))
        child[stream].once('end', () => this.send({ id, type: 'end', stream }))
      }
    } catch (error) {
      this.send({ id, type: 'error', error: String(error) })
      this.send({ id, type: 'close', code: null, signal: null })
    }
  }
  private async kill(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals = 'SIGTERM'): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return
    if (process.platform !== 'win32' || !child.pid) { child.kill(signal); return }
    await new Promise<void>(resolve => {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
      killer.once('exit', () => resolve())
      killer.once('error', () => { child.kill(signal); resolve() })
    })
  }
}
