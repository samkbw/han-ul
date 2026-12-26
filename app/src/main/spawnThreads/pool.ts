import { RelayChild, type Launch, type Reply, type Request } from './relay'

export type Transport = { send: (request: Request) => void; close: () => Promise<void> }
export type HostFactory = (receive: (message: Reply) => void, exited: (error: Error) => void) => Promise<Transport>
type Host = {
  connection: Promise<Transport>; busy?: number; dead: boolean; children: Set<number>;
  idle?: ReturnType<typeof setTimeout>; stopped?: () => void
}

export class SpawnPool {
  private hosts: Host[] = []
  private children = new Map<number, RelayChild>()
  private launches = new Map<number, { launch: Launch; duration?: number; executable?: string }>()
  private waiting: { id: number; launch: Launch; assign: (host: Host) => void }[] = []
  private closing = new Set<Promise<void>>()
  private sequence = 0
  private stopping = false
  constructor(private factory: HostFactory, private info: (message: string) => void,
    private warn: (message: string) => void, private idleMs = 5000, private cap = 32) {}

  warm(): void { if (!this.hosts.length && !this.stopping) this.add() }
  private add(): Host {
    const host: Host = { connection: undefined!, dead: false, children: new Set() }
    this.hosts.push(host)
    host.connection = Promise.resolve().then(() => this.factory(message => this.receive(host, message), error => this.exited(host, error)))
    void host.connection.catch(error => this.exited(host, error))
    return host
  }
  private exited(host: Host, error: Error): void {
    if (host.dead) return
    host.dead = true
    clearTimeout(host.idle)
    this.hosts = this.hosts.filter(h => h !== host)
    for (const id of host.children) {
      this.children.get(id)?.fail(error)
      this.children.delete(id); this.launches.delete(id)
    }
    host.children.clear()
    host.stopped?.()
    this.drain()
  }
  private receive(host: Host, message: Reply): void {
    if (message.type === 'stopped') { host.stopped?.(); return }
    const info = this.launches.get(message.id)
    if (message.type === 'launched') {
      if (info) { info.duration = message.duration; info.executable = message.executable }
    }
    if (message.type === 'spawn' && info) this.info(`${info.launch.bin} start pid=${message.pid} cwd=${info.launch.cwd ?? ''} spawn=${info.duration}ms executable=${info.executable}`)
    if (message.type === 'launched' || message.type === 'error') {
      if (host.busy === message.id) host.busy = undefined
      this.drain()
    }
    this.children.get(message.id)?.receive(message)
    if (message.type === 'close') {
      host.children.delete(message.id)
      this.children.delete(message.id); this.launches.delete(message.id)
    }
    this.idle(host)
  }
  private idle(host: Host): void {
    clearTimeout(host.idle)
    if (this.stopping || host.dead || host.busy !== undefined || host.children.size || this.hosts.length <= 1) return
    host.idle = setTimeout(() => {
      if (this.hosts.length <= 1) return
      this.hosts = this.hosts.filter(h => h !== host)
      this.info('spawn thread idle; closing extra thread')
      const closing = this.close(host).catch(error => this.warn(String(error)))
      this.closing.add(closing)
      void closing.finally(() => this.closing.delete(closing))
    }, this.idleMs)
    host.idle.unref()
  }
  spawn(launch: Launch): RelayChild {
    const id = ++this.sequence
    let assign!: (host: Host) => void
    const assigned = new Promise<Host>(resolve => { assign = resolve })
    const child = new RelayChild(id, request => {
      void assigned.then(host => host.connection).then(transport => transport.send(request)).catch(error => child.fail(error))
    })
    this.children.set(id, child); this.launches.set(id, { launch })
    this.waiting.push({ id, launch, assign })
    this.drain()
    return child
  }
  private drain(): void {
    if (this.stopping) return
    while (this.waiting.length) {
      let host = this.hosts.find(h => !h.dead && h.busy === undefined)
      if (!host) {
        if (this.hosts.length >= this.cap) { this.warn(`spawn thread safety cap hit (${this.cap}); waiting for an idle thread`); return }
        host = this.add()
      }
      clearTimeout(host.idle)
      const request = this.waiting.shift()!
      host.busy = request.id; host.children.add(request.id)
      request.assign(host)
      void host.connection.then(transport => transport.send({ id: request.id, type: 'spawn', launch: request.launch }))
        .catch(error => this.exited(host!, error))
    }
  }
  private async close(host: Host): Promise<void> {
    clearTimeout(host.idle)
    if (host.dead) return
    const transport = await host.connection
    if (host.dead) return
    await new Promise<void>(resolve => { host.stopped = resolve; transport.send({ id: 0, type: 'shutdown' }) })
    await transport.close()
    host.dead = true
  }
  async stop(): Promise<void> {
    this.stopping = true
    for (const request of this.waiting.splice(0)) {
      this.children.get(request.id)?.fail(new Error('Spawn pool stopped'))
      this.children.delete(request.id); this.launches.delete(request.id)
    }
    await Promise.all(this.hosts.map(host => this.close(host)))
    await Promise.all(this.closing)
    this.hosts = []
  }
}
