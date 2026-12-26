import { createServer, type Socket } from 'node:net'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'

/** The official control socket speaks WebSocket; proxy forwards its raw bytes. */
export class CodexProxyTransport {
  readonly ready: Promise<void>
  private server = createServer()
  private socket?: Socket
  private websocket?: WebSocket
  private closed = false
  constructor(private child: ChildProcessWithoutNullStreams, receive: (message: any) => void, failed: (message: string) => void) {
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error('Codex proxy handshake timed out')), 15000)
      const fail = (error: unknown) => {
        clearTimeout(timer); reject(error)
        if (!this.closed) { this.close(); failed(String(error)) }
      }
      child.once('error', fail)
      child.once('exit', code => fail(new Error(`Codex proxy exited (${code})`)))
      this.server.once('error', fail)
      this.server.once('connection', socket => {
        this.socket = socket
        this.server.close()
        socket.on('error', fail)
        socket.on('close', () => fail(new Error('Codex proxy socket closed')))
        socket.pipe(child.stdin)
        child.stdout.pipe(socket)
      })
      this.server.listen(0, '127.0.0.1', () => {
        if (this.closed) { this.server.close(); return }
        const address = this.server.address() as { port: number }
        const ws = this.websocket = new WebSocket(`ws://127.0.0.1:${address.port}`)
        ws.onopen = () => { clearTimeout(timer); resolve() }
        ws.onerror = () => fail(new Error('Codex proxy WebSocket failed'))
        ws.onclose = () => { if (!this.closed) fail(new Error('Codex proxy WebSocket closed')) }
        ws.onmessage = event => {
          try { receive(JSON.parse(String(event.data))) } catch (error) { fail(error) }
        }
      })
    })
    this.ready.catch(() => undefined)
  }
  send(message: unknown) {
    if (this.closed || this.websocket?.readyState !== WebSocket.OPEN) throw new Error('Codex proxy socket closed')
    this.websocket.send(JSON.stringify(message))
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.websocket?.close()
    this.socket?.destroy()
    this.server.close()
  }
}
