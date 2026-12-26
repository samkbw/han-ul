import type { RemoteControlState } from '../../shared/remoteControl'
import { log } from '../log'
export class ClaudeRemoteControl {
  state: RemoteControlState = { status: 'disconnected' }
  available?: boolean
  private token = 0
  constructor(private control: (request: Record<string, unknown>) => Promise<any>, private changed: () => void, private notice: (text: string) => void) {}
  reset() { this.token++; this.state = { status: 'disconnected' }; this.changed() }
  async toggle(auto = false): Promise<void> {
    const started = Date.now(), token = ++this.token
    const enabling = this.state.status === 'disconnected'
    log.info('claude', `remote_control start enabled=${enabling}`)
    const connecting = this.state.status === 'connecting'
    this.state = enabling ? { status: 'connecting' } : connecting ? { status: 'disconnected' } : this.state
    this.changed()
    try {
      // 공식 대조(2026-12-15): VS Code Claude 확장 enableRemoteControl(줄 번호 미기록)·https://code.claude.com/docs/en/remote-control — 같은 SDK 제어 요청 remote_control로 리모트를 켠다.
      const result = await this.control({ subtype: 'remote_control', enabled: enabling })
      if (token !== this.token) return
      if (enabling) {
        if (!result.session_url) throw new Error('Bridge did not return a session URL')
        this.state = { status: 'connected', sessionUrl: result.session_url, connectUrl: result.connect_url }
        this.notice(`Remote Control is active · Continue here, on your phone, or at [claude.ai/code](${result.session_url})`)
      } else {
        this.state = { status: 'disconnected' }
        this.notice('Remote Control disabled.')
      }
    } catch (e) {
      if (token !== this.token) return
      const error = e instanceof Error ? e.message : String(e)
      const unsupported = /unknown (control )?(request )?subtype|unsupported control request/i.test(error)
      if (unsupported) this.available = false
      this.state = !enabling || auto || unsupported ? { status: 'disconnected' } : { status: 'error', error }
      log.warn('claude', `remote_control error duration=${Date.now() - started}ms: ${error}`)
    } finally {
      if (token === this.token) this.changed()
      log.info('claude', `remote_control done duration=${Date.now() - started}ms`)
    }
  }
}
