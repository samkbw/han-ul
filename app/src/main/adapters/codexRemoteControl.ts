import type { RemoteControlState } from '../../shared/remoteControl'
import { log, logOp } from '../log'

const codexRemoteConflictHelp = 'ChatGPT 앱을 완전히 종료한 뒤 한울에서 리모트 연결을 다시 시도해 주세요. 한울에서 연결이 완료되면 ChatGPT 앱을 다시 열어도 됩니다.'
const codexRemoteConnectionError = 'Codex 리모트 연결에 실패했습니다.'

export class CodexRemoteControl {
  state: RemoteControlState = { status: 'disconnected' }
  available = false
  private timer?: ReturnType<typeof setTimeout>
  private closed = false
  constructor(private call: (method: string, params: unknown) => Promise<any>, private changed: () => void, private unsupported: () => void = () => {}) {}
  update(value: any) {
    const status = value.status === 'disabled' ? 'disconnected' : value.status === 'errored' ? 'error' : value.status
    const conflict = this.state.error === codexRemoteConflictHelp
    if (status === 'connecting' && conflict) return
    const error = status === 'error' ? (conflict ? codexRemoteConflictHelp : codexRemoteConnectionError) : undefined
    this.state = { ...this.state, status, error, serverName: value.serverName }
    this.changed()
  }
  observeDiagnostic(line: string) {
    if (this.closed || !line.includes('Remote app server already online')) return
    try {
      const event = JSON.parse(line)
      const failure = event?.fields?.error
      if (event?.target !== 'codex_app_server_transport::transport::remote_control::websocket'
        || typeof failure !== 'string' || !/HTTP error:\s*409\b[^\r\n]*Remote app server already online/i.test(failure)
        || this.state.error === codexRemoteConflictHelp) return
      this.state = { ...this.state, status: 'error', error: codexRemoteConflictHelp }
      this.changed()
    } catch (error) { log.debug('codex', `unrecognized remote connection diagnostic: ${String(error)}`) }
  }
  private async request(method: string, params: unknown = {}) {
    try { return await logOp('codex', method, () => this.call(method, params)) }
    catch (error: any) {
      if (/Remote app server already online/i.test(String(error))) throw new Error(codexRemoteConflictHelp, { cause: error })
      if (error?.code === -32601 || error?.code === -32602 || /unknown variant|method not found|unsupported|experimental/i.test(String(error))) { this.available = false; this.unsupported(); this.close(); this.changed(); return }
      throw error
    }
  }
  async read() { const value = await this.request('remoteControl/status/read'); if (value) this.update(value) }
  async toggle() {
    if (!this.available) return
    await this.request(this.state.status === 'disconnected' ? 'remoteControl/enable' : 'remoteControl/disable')
    if (this.available) await this.read()
  }
  async pair() {
    if (!this.available) return
    this.close(); this.closed = false
    const result = await this.request('remoteControl/pairing/start', { manualCode: true })
    if (!result) return
    this.state = { ...this.state, pairing: { code: result.manualPairingCode ?? result.pairingCode, expiresAt: result.expiresAt } }
    this.changed()
    const poll = async () => {
      if (this.closed || Date.now() >= result.expiresAt * 1000) return
      try {
        const value = await this.request('remoteControl/pairing/status', { pairingCode: result.pairingCode })
        if (this.closed || !value) return
        if (value.claimed) { this.state = { ...this.state, pairing: { ...this.state.pairing!, claimed: true } }; this.changed(); return }
        this.timer = setTimeout(() => void poll(), 2000)
      } catch (error) {
        this.state = { ...this.state, error: String(error) }; this.changed()
        log.warn('codex', `pairing status error: ${String(error)}`)
      }
    }
    this.timer = setTimeout(() => void poll(), 2000)
  }
  close() { this.closed = true; clearTimeout(this.timer) }
}
