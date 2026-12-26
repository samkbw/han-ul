// '/' 명령 목록 제공: 총괄 세션이 열릴 때 받은 목록을 기억하고, 없으면(대화 전) 공식 도구에 프롬프트 없이 물어본다.
import type { Adapter, Provider } from '../adapters/types'
import type { SlashCommand } from '../../shared/ipc-types'
import { defaultAccount } from '../conversation'
import { errMsg, log, logOp } from '../log'
import type { DB } from '../store/db'
import { CommandCache } from '.'

export class Commands {
  readonly cache = new CommandCache()
  private probes = new Map<string, Promise<SlashCommand[]>>()
  constructor(private db: DB, private adapters: Record<Provider, Adapter>) {
    const claude = adapters.claude as Adapter & { onCommands?: (acc: { id: string }, cwd: string, list: SlashCommand[]) => void }
    if ('onCommands' in claude) claude.onCommands = (acc, cwd, list) => { this.cache.put(acc.id, cwd, list); log.info('commands', `claude initialize commands count=${list.length} for ${acc.id}`) }
  }
  forget(accountId: string): void { this.cache.forget(accountId) }
  /** 해당 계정·폴더의 공식 목록만 제공한다. */
  async list(provider: Provider, cwd: string): Promise<SlashCommand[]> {
    const account = defaultAccount(this.db, provider)
    const adapter = this.adapters[provider]
    let list = this.cache.get(account.id, cwd)
    if (!list && adapter.listCommands) {
      const key = `${account.id}|${cwd.toLowerCase()}`
      let probe = this.probes.get(key)
      if (!probe) {
        probe = logOp('commands', `list ${provider} ${cwd}`, () => adapter.listCommands!(account, cwd))
        this.probes.set(key, probe)
        void probe.finally(() => this.probes.delete(key)).catch(() => undefined)
      }
      try { list = await probe; this.cache.put(account.id, cwd, list) }
      catch (e) { log.warn('commands', `list ${provider} failed: ${errMsg(e)}`); list = [] }
    }
    if (!list?.length) log.warn('commands', `${provider} ${provider === 'claude' ? 'initialize commands' : 'skills/list'} unavailable or empty count=0`)
    else log.info('commands', `${provider} ${provider === 'claude' ? 'initialize commands' : 'skills/list'} count=${list.length}`)
    return (list ?? []).filter(c => c.source !== 'codex-command' || (adapter as Adapter & { commandAvailable?: (name: string) => boolean }).commandAvailable?.(c.name) !== false)
  }
}
