import { EventEmitter } from 'node:events'
import { AsyncResource } from 'node:async_hooks'
import { Readable, Writable } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'

export type Request = { id: number; type: string; [key: string]: any }
export type Reply = Request
export type Launch = { bin: string; args: string[]; env: NodeJS.ProcessEnv; cwd?: string }

export class RelayChild extends EventEmitter {
  pid?: number
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  killed = false
  confirmingKill = false
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr: Readable
  private callbacks = new Map<number, (error?: Error | null) => void>()
  private sequence = 0
  private closed = false
  private context = new AsyncResource('SpawnCli')
  private resolveKilled!: () => void
  readonly terminated = new Promise<void>(resolve => { this.resolveKilled = resolve })
  constructor(readonly id: number, private transmit: (request: Request) => void) {
    super()
    const readable = (stream: string) => new Readable({ read: () => this.transmit({ id, type: 'resume', stream }) })
    this.stdout = readable('stdout')
    this.stderr = readable('stderr')
    this.stdin = new Writable({
      write: (chunk, _encoding, callback) => this.input('write', callback, Buffer.from(chunk).toString('base64')),
      final: callback => this.input('end', callback)
    })
  }
  private input(type: string, callback: (error?: Error | null) => void, data?: string): void {
    const seq = ++this.sequence
    this.callbacks.set(seq, callback)
    this.transmit({ id: this.id, type, seq, data })
  }
  asChild(): ChildProcessWithoutNullStreams { return this as unknown as ChildProcessWithoutNullStreams }
  kill(signal: NodeJS.Signals = 'SIGTERM', confirm = false): boolean {
    if (this.closed) return false
    this.killed = true
    this.confirmingKill = confirm
    this.transmit({ id: this.id, type: 'kill', signal, confirm })
    return true
  }
  receive(message: Reply): void {
    this.context.runInAsyncScope(() => this.deliver(message))
  }
  private deliver(message: Reply): void {
    switch (message.type) {
      case 'spawn': this.pid = message.pid; this.emit('spawn'); break
      case 'data': {
        const stream = message.stream === 'stdout' ? this.stdout : this.stderr
        if (!stream.push(Buffer.from(message.data, 'base64'))) this.transmit({ id: this.id, type: 'pause', stream: message.stream })
        break
      }
      case 'end': (message.stream === 'stdout' ? this.stdout : this.stderr).push(null); break
      case 'ack': {
        const callback = this.callbacks.get(message.seq)
        this.callbacks.delete(message.seq)
        callback?.(message.error ? Object.assign(new Error(message.error), { code: message.code }) : undefined)
        break
      }
      case 'stdinError': this.stdin.destroy(Object.assign(new Error(message.error), { code: message.code })); break
      case 'error': this.emit('error', Object.assign(new Error(message.error), { code: message.code })); break
      case 'exit': this.exitCode = message.code; this.signalCode = message.signal; this.emit('exit', message.code, message.signal); break
      case 'killed':
        this.resolveKilled()
        if (message.error) this.emit('killFailed', new Error(message.error))
        break
      case 'close':
        if (this.closed) break
        this.closed = true
        this.exitCode = message.code; this.signalCode = message.signal
        this.stdout.push(null); this.stderr.push(null)
        for (const callback of this.callbacks.values()) callback(new Error('Process closed'))
        this.callbacks.clear()
        this.stdin.destroy()
        this.resolveKilled()
        this.emit('close', message.code, message.signal)
        this.context.emitDestroy()
        break
    }
  }
  fail(error: Error): void {
    if (this.closed) return
    this.emit('disconnected', error)
    this.receive({ id: this.id, type: 'error', error: error.message })
    this.receive({ id: this.id, type: 'exit', code: null, signal: null })
    this.receive({ id: this.id, type: 'close', code: null, signal: null })
  }
}
