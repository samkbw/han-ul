// 애드온의 MCP 호출: Codex app-server 공식 mcpServer/tool/call. AI 턴을 쓰지 않는 임시(ephemeral) 스레드에서 부른다.
import type { Account } from '../adapters/types'
import type { CodexAdapter } from '../adapters/codex'
import { t } from '../../shared/i18n'
import { errMsg, log, logOp } from '../log'

interface Connection { call(method: string, params: unknown): Promise<any>; close(): Promise<void>; threadId: string }

export class AddonMcp {
  private current?: { key: string; ready: Promise<Connection>; calls: number }
  private timer?: ReturnType<typeof setTimeout>
  constructor(private codex: Pick<CodexAdapter, 'connectMcp'>, private account: () => Promise<Account | undefined>, private cwd: () => string, private idleMs = 5 * 60_000) {}

  private async open(account: Account, cwd: string, failed: () => void): Promise<Connection> {
    const connection = await this.codex.connectMcp(account, cwd, { failed, declineRequests: true })
    try {
      const { thread } = await connection.call('thread/start', { cwd, ephemeral: true })
      return { ...connection, threadId: thread.id }
    } catch (e) { await connection.close(); throw e }
  }

  async call(server: string, tool: string, args: unknown): Promise<unknown> {
    const account = await this.account()
    if (!account) throw new Error(t('main:addonNeedsCodex'))
    return logOp('addons', `MCP ${server}/${tool}`, async () => {
      const cwd = this.cwd(), key = `${account.id}:${cwd}`
      if (this.current && this.current.key !== key) this.close()
      clearTimeout(this.timer)
      const entry: NonNullable<typeof this.current> = this.current ??= { key, calls: 0, ready: this.open(account, cwd, () => { if (this.current === entry) this.current = undefined }) }
      entry.calls++
      try {
        const connection = await entry.ready.catch(e => { if (this.current === entry) this.current = undefined; throw e })
        return await connection.call('mcpServer/tool/call', { threadId: connection.threadId, server, tool, arguments: args ?? {} })
      } finally {
        if (!--entry.calls && this.current === entry) {
          this.timer = setTimeout(() => this.close(), this.idleMs)
          this.timer.unref?.()
        }
      }
    })
  }

  private close(): void {
    const entry = this.current
    this.current = undefined
    clearTimeout(this.timer)
    void entry?.ready.then(connection => connection.close()).catch(e => log.warn('addons', `MCP 연결 닫기: ${errMsg(e)}`))
  }
}
