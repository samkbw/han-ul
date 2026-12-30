import { t } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { isDefaultHome } from './loginInfo'
import type { LoginInfo, ProviderStatus, LoginStatus } from '../../shared/ipc-types'
import path from 'node:path'
import type { Account, Adapter, Provider, Usage, UsageBlock } from '../adapters/types'
import { usageKnown } from '../../shared/usageWindows'
import { claudeUsageResetAt } from '../adapters/claude'
import { defaultAccount } from '../conversation'
import { normalizeModels } from '../conversation/handoff'
import { errMsg, log, logOp, logOpSync } from '../log'
import type { DB } from '../store/db'
import { events } from '../events'
import { addedAccountAlias, assertAliasFree, cleanAlias } from './alias'

const USAGE_MAX_AGE_MS = 60_000
const USAGE_WAIT_MS = 1_500

export class Accounts {
  private cache = new Map<string, Usage>()
  /** 작업 중 공식 오류로 한도에 막힌 계정. 풀리는 시각·성공한 답·사용량 확인·다시 로그인 때 푼다 */
  private blocks = new Map<string, UsageBlock>()
  private usageReads = new Map<string, Promise<Usage | null>>()
  private infos = new Map<string, Promise<LoginInfo>>()
  /** 로그인 상태(공식 상태 명령). 로그인·연결 끊기·지우기·"다시 확인" 때만 다시 읽는다. 확인하지 못한 결과는 기억하지 않는다 */
  private statuses = new Map<string, Promise<LoginStatus>>()
  private loginStatus(account: Account): Promise<LoginStatus> {
    let status = this.statuses.get(account.id)
    if (!status) {
      status = this.adapters[account.provider].loginStatus(account)
      this.statuses.set(account.id, status)
      const forget = () => { if (this.statuses.get(account.id) === status) this.statuses.delete(account.id) }
      status.then(login => { if (login === 'unknown') forget() }, forget)
      log.info('accounts', `login status ${account.id} read`)
    }
    return status
  }
  private forgetLogin(id: string): void { this.infos.delete(id); this.statuses.delete(id) }
  /** 기본 계정 연결 끊기·계정 지우기 확인 창. true면 진행 */
  confirm: (message: string, action: string) => Promise<boolean> = async () => false
  /** 이 계정의 열린 세션(리드·맡은 일)을 멈추고 닫는다 */
  closeSessions: (accountId: string) => Promise<void> = async () => undefined
  cancelQuestions: (accountId: string) => Promise<void> = async () => undefined
  /** 계정을 지운 뒤(명령 목록 등 기억 지우기) */
  onRemoved: (accountId: string) => void = () => undefined
  constructor(private db: DB, private userData: string, private adapters: Record<Provider, Adapter>) {}
  get(id: string): Account & { workerModel: string; workerEffort: string; teamExcluded: boolean } {
    const row = this.db.prepare('SELECT id, provider, name, home, worker_model AS workerModel, worker_effort AS workerEffort, team_excluded AS teamExcluded FROM accounts WHERE id=?').get(id) as (Account & { workerModel: string; workerEffort: string; teamExcluded: number }) | undefined
    if (!row) throw new Error(t('main:accountMissing'))
    return { ...row, teamExcluded: row.teamExcluded === 1 }
  }
  /** 팀원에서 제외: 로그인은 그대로 두고 일을 맡기지 않는다(리드로는 쓸 수 있다). 앱 전체 설정 */
  setTeamExcluded(id: string, excluded: boolean): void {
    logOpSync('accounts', `team excluded ${id}=${excluded}`, () => {
      if (typeof excluded !== 'boolean') throw new Error(t('main:invalidExclusion'))
      this.get(id)
      this.db.prepare('UPDATE accounts SET team_excluded=? WHERE id=?').run(excluded ? 1 : 0, id)
      events.emit('account.changed', { accountId: id })
    })
  }
  teamExcludedIds(): Set<string> {
    const rows = this.db.prepare('SELECT id FROM accounts WHERE team_excluded=1').all() as { id: string }[]
    return new Set(rows.map(row => row.id))
  }
  rememberUsage(id: string, usage: Usage) {
    const known = this.cache.get(id)
    if (usageKnown(usage) && (!known || usage.checkedAt >= known.checkedAt)) this.cache.set(id, usage)
  }
  private forgetUsage(id: string): void { this.cache.delete(id); this.usageReads.delete(id); this.blocks.delete(id) }
  block(id: string, block: UsageBlock): void {
    // Codex 구독 계정은 사용량 조회가 막힘과 풀림을 직접 알려 준다
    if (this.get(id).provider === 'codex' && this.cache.get(id)?.windows.length) { log.info('accounts', `block ${id}: left to the usage read`); return }
    this.blocks.set(id, block)
    log.warn('accounts', `blocked ${id} reason=${block.reason} resetsAt=${block.resetsAt ?? 'unknown'}`)
    events.emit('account.changed', { accountId: id })
  }
  unblock(id: string): void {
    if (!this.blocks.delete(id)) return
    log.info('accounts', `unblocked ${id}`)
    events.emit('account.changed', { accountId: id })
  }
  private withBlock(id: string, usage: Usage): Usage {
    const block = this.blocks.get(id)
    if (!block) return usage
    if (block.resetsAt !== undefined && block.resetsAt * 1000 <= Date.now()) { this.blocks.delete(id); log.info('accounts', `block reset ${id}`); return usage }
    return { ...usage, blocked: block }
  }
  /** 기억해 둔 사용량(새로 읽지 않음) */
  knownUsage(id: string): Usage | null { const usage = this.cache.get(id); return usage ? this.withBlock(id, usage) : null }
  cachedUsage() {
    return [...this.cache].map(([id, usage]) => ({ account: this.get(id), usage: this.withBlock(id, usage) }))
  }
  async list(known: ProviderStatus[] = []) {
    for (const provider of ['claude', 'codex'] as const) defaultAccount(this.db, provider)
    const rows = this.db.prepare('SELECT id FROM accounts').all() as { id: string }[]
    const list = await Promise.all(rows.map(async ({ id }) => {
      const account = this.get(id), adapter = this.adapters[account.provider]
      const status = isDefaultHome(account) ? known.find(s => s.provider === account.provider) : undefined
      if (status) return { account, isDefault: true, installed: status.installed, version: status.version, login: status.login }
      const installed = await adapter.checkInstalled()
      return { account, isDefault: isDefaultHome(account), ...installed, login: installed.installed ? await this.loginStatus(account) : 'logged_out' as const }
    }))
    // 기본 계정 먼저, 그다음 추가한 순서(rows는 rowid 순)
    return [...list.filter(r => r.isDefault), ...list.filter(r => !r.isDefault)]
  }
  /** 추가 계정. 별칭을 안 주면 'Claude 추가 계정'(쓰는 중이면 번호)으로 만든다 */
  async add(provider: Provider, alias?: string) {
    if (!['claude', 'codex'].includes(provider)) throw new Error(t('ai:chooseAI'))
    const name = alias === undefined ? addedAccountAlias(this.db, provider) : cleanAlias(alias)
    return logOp('accounts', `add ${provider}`, () => {
      assertAliasFree(this.db, name)
      const id = randomUUID(), home = path.join(this.userData, 'accounts', id)
      mkdirSync(home, { recursive: true })
      this.db.prepare('INSERT INTO accounts(id,provider,name,home) VALUES(?,?,?,?)').run(id, provider, name, home)
      events.emit('account.changed', { accountId: id })
      return this.get(id)
    })
  }
  /** 계정 별칭 바꾸기(기본·추가 계정 모두). 앞뒤 공백·대소문자 무시 중복은 막는다 */
  async rename(id: string, alias: string): Promise<Account & { workerModel: string; workerEffort: string; teamExcluded: boolean }> {
    const name = cleanAlias(alias)
    return logOp('accounts', `rename ${id}`, () => {
      this.get(id)
      assertAliasFree(this.db, name, id)
      this.db.prepare('UPDATE accounts SET name=? WHERE id=?').run(name, id)
      events.emit('account.changed', { accountId: id })
      return this.get(id)
    })
  }
  async login(id: string) {
    const account = this.get(id)
    return logOp('accounts', `login ${id}`, async () => {
      await this.adapters[account.provider].login(account)
      this.forgetLogin(id); this.forgetUsage(id)
      return this.loginStatus(account)
    })
  }
  /** 진행 중인 로그인 취소(공식 취소가 있는 AI만, 없으면 false) */
  async cancelLogin(id: string): Promise<boolean> {
    const account = this.get(id)
    return this.adapters[account.provider].cancelLogin?.(account) ?? false
  }
  /** 공식 상태 명령의 로그인 정보. 기억해 두고 refresh·로그인·연결 끊기 때 다시 읽는다 */
  async loginInfo(id: string, refresh = false): Promise<LoginInfo> {
    const account = this.get(id), adapter = this.adapters[account.provider]
    if (refresh) this.forgetLogin(id)
    let info = this.infos.get(id)
    if (!info) {
      info = logOp('accounts', `login info ${id}`, async () => {
        if (!(await adapter.checkInstalled()).installed) return { loggedIn: false, note: t('main:toolMissing'), checkedAt: Date.now() }
        if (adapter.loginInfo) return adapter.loginInfo(account)
        const login = await adapter.loginStatus(account)
        return { loggedIn: login === 'unknown' ? null : login === 'ok', checkedAt: Date.now() }
      })
      this.infos.set(id, info)
      info.catch(() => this.infos.delete(id))
    }
    return info
  }
  /** 연결 끊기: 기본 계정은 PC 전체 로그아웃이라 확인을 받는다. 세션을 먼저 닫고 공식 logout을 실행한다 */
  async logout(id: string, confirmed = false): Promise<boolean> {
    const account = this.get(id), adapter = this.adapters[account.provider]
    if (!adapter.logout) throw new Error(t('main:disconnectUnsupported'))
    const name = account.provider === 'claude' ? 'Claude' : 'Codex'
    if (isDefaultHome(account) && !confirmed && !(await this.confirm(t('main:disconnectConfirm', { name }), t('main:disconnect')))) {
      log.info('accounts', `logout ${id} cancelled`); return false
    }
    await logOp('accounts', `logout ${id}`, async () => {
      await this.closeSessions(id)
      await adapter.logout!(account)
    }).finally(() => { this.forgetLogin(id); this.forgetUsage(id); events.emit('account.changed', { accountId: id }) })
    return true
  }
  /** 계정 지우기(추가 계정만): 확인 → 세션 닫기 → 연결 끊기 → 목록에서 뺌. 계정 폴더와 대화 기록은 PC에 남는다.
   * 연결을 끊지 못하면 지우지 않는다. 공식 도구가 없으면 로그인 정보가 남을 수 있음을 묻고 뺀다 */
  async remove(id: string): Promise<boolean> {
    const account = this.get(id)
    if (isDefaultHome(account)) throw new Error(t('main:defaultAccount'))
    const adapter = this.adapters[account.provider], provider = account.provider === 'claude' ? 'Claude' : 'Codex'
    const { installed } = await adapter.checkInstalled()
    if (!(await this.confirm(t(installed ? 'main:removeAccountConfirm' : 'main:removeAccountNoTool', { name: account.name, provider }), t('main:removeAccount')))) {
      log.info('accounts', `remove ${id} cancelled`); return false
    }
    await logOp('accounts', `remove ${id}`, async () => {
      await this.closeSessions(id)
      if (installed) {
        try { await adapter.logout?.(account) }
        catch (e) {
          this.forgetLogin(id)
          throw new Error(t('main:removeAccountFailed', { error: errMsg(e) }))
        }
      } else log.warn('accounts', `remove ${id} without logout: ${provider} not runnable`)
      await this.cancelQuestions(id)
      this.db.prepare('DELETE FROM accounts WHERE id=?').run(id)
      this.forgetLogin(id); this.forgetUsage(id); this.onRemoved(id)
      events.emit('account.changed', { accountId: id })
    })
    return true
  }
  async models(id: string): Promise<string[]> {
    const account = this.get(id)
    return normalizeModels(await this.adapters[account.provider].listModels(account))
  }
  async workerModel(id: string, model: string): Promise<void> {
    if (!(await this.models(id)).includes(model)) throw new Error(t('main:modelUnavailable'))
    this.db.prepare('UPDATE accounts SET worker_model=? WHERE id=?').run(model, id)
    events.emit('account.changed', { accountId: id })
  }
  async workerEffort(id: string, effort: string): Promise<void> {
    const account = this.get(id)
    if (!(await this.adapters[account.provider].listEfforts?.(account) ?? ['default']).includes(effort)) throw new Error(t('main:effortUnavailable'))
    this.db.prepare('UPDATE accounts SET worker_effort=? WHERE id=?').run(effort, id)
    events.emit('account.changed', { accountId: id })
  }
  /** 기억값은 바로 쓰고, 새 값이 필요한 호출만 진행 중인 조회를 끝까지 기다린다. */
  async usage(id: string, { fresh = false } = {}): Promise<Usage | null> {
    const known = this.knownUsage(id)
    const now = Date.now()
    let account: Account | undefined
    if (!fresh && known && now - known.checkedAt < USAGE_MAX_AGE_MS) {
      const resetsAt = claudeUsageResetAt(known)
      if (resetsAt === undefined || resetsAt * 1000 > now) return known
      account = this.get(id)
      if (account.provider !== 'claude') return known
    }
    let read = this.usageReads.get(id)
    if (!read) {
      const current = account ?? this.get(id)
      const pending: Promise<Usage | null> = logOp('accounts', `usage ${id}`, async () => {
        const usage = await this.adapters[current.provider].readUsage(current)
        if (!usageKnown(usage)) throw new Error(t('ai:usageFailed'))
        return usage
      }).then(usage => {
        if (this.usageReads.get(id) !== pending) return null
        this.rememberUsage(id, usage)
        return this.knownUsage(id)
      }, () => null).finally(() => {
        if (this.usageReads.get(id) === pending) this.usageReads.delete(id)
      })
      this.usageReads.set(id, pending)
      read = pending
    }
    if (fresh) return read
    if (known) return known
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<null>(resolve => {
      timer = setTimeout(() => {
        log.warn('accounts', `usage ${id} not ready in ${USAGE_WAIT_MS}ms, deciding without it`)
        resolve(null)
      }, USAGE_WAIT_MS)
    })
    try { return await Promise.race([read, timeout]) ?? this.knownUsage(id) }
    finally { clearTimeout(timer) }
  }
}
