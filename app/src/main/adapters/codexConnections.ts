import { t } from '../../shared/i18n'
import type { CodexRemoteSettings } from '../../shared/remoteControl'
import { log } from '../log'
import { Rpc } from './codex'
import { sharedCodexDaemon } from './codexDaemon'
import { detectCodexFeatures, persistCodexFeatures } from './codexFeatures'
import { CodexRemoteControl } from './codexRemoteControl'
import { spawnCli } from './process'
import type { Account } from './types'

interface Connection {
  accountId: string
  rpc: Rpc
  remote: CodexRemoteControl
}
const runtime = { spawn: spawnCli, daemon: sharedCodexDaemon, features: detectCodexFeatures }

/** The machine's shared app-server owns remote control, independent of any open thread. */
export class CodexConnections {
  private connection?: Connection
  private pending = Promise.resolve()

  constructor(private featureFile: string, private changed: (value: CodexRemoteSettings) => void, private services = runtime) {}

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const work = this.pending.then(run)
    this.pending = work.then(() => undefined, () => undefined)
    return work
  }

  update(account: Account, enabled?: boolean): Promise<CodexRemoteSettings> {
    return this.serialize(async () => {
      if (this.connection && this.connection.accountId !== account.id) await this.disconnect()
      const remote = this.connection?.remote ?? await this.connect(account)
      if (!remote) return { available: false, status: 'disconnected' }
      if (remote.available) await remote.read()
      if (enabled !== undefined && enabled !== (remote.state.status !== 'disconnected')) await remote.toggle()
      return { ...remote.state, available: remote.available }
    })
  }

  private async connect(account: Account): Promise<CodexRemoteControl | undefined> {
    const features = await this.services.features(this.services.spawn, account, this.featureFile)
    if (features.shapes.remoteControl !== true) return undefined
    const daemon = await this.services.daemon(account)
    if (!daemon.ready) throw new Error(daemon.error ?? t('ai:daemonMissing'))

    const remote = new CodexRemoteControl(
      (method, params) => rpc.call(method, params),
      () => { if (this.connection === connection) this.changed({ ...remote.state, available: remote.available }) },
      () => { features.shapes.remoteControl = false; persistCodexFeatures(features, this.featureFile) },
    )
    const rpc = new Rpc(this.services.spawn, account, undefined, [], true, false, line => remote.observeDiagnostic(line))
    const connection = { accountId: account.id, rpc, remote }
    rpc.receive = message => { if (message.method === 'remoteControl/status/changed' && message.params) remote.update(message.params) }
    rpc.failed = message => {
      if (this.connection !== connection) return
      this.connection = undefined
      remote.close()
      this.changed({ status: 'error', available: false, error: message })
      void rpc.close().catch(error => log.warn('codex', `settings proxy close: ${String(error)}`))
    }
    try {
      await rpc.init(true, false)
      remote.available = true
      this.connection = connection
      return remote
    } catch (error) {
      remote.close()
      await rpc.close()
      throw error
    }
  }

  close(accountId?: string): Promise<void> {
    return this.serialize(async () => {
      if (!accountId || this.connection?.accountId === accountId) await this.disconnect()
    })
  }

  private async disconnect() {
    const connection = this.connection
    this.connection = undefined
    if (!connection) return
    connection.remote.close()
    await connection.rpc.close()
  }
}
