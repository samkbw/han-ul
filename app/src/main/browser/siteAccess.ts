// AI가 브라우저 탭을 볼 때 사이트별 허용(2026-12-11 결정). 개발 서버(localhost)는 묻지 않고 나머지는 처음에 묻는다.
export type SiteAnswer = 'once' | 'always' | 'deny'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** 주소 → 허용 단위(프로토콜·호스트·포트). http·https만 */
export function siteOf(address: string): { site: string; local: boolean } | undefined {
  let url: URL
  try { url = new URL(address) } catch { return undefined }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  return { site: url.origin, local: LOCAL_HOSTS.has(url.hostname) || url.hostname.endsWith('.localhost') }
}

type Store = { read(): string | undefined; save(value: string): void }
/** 새 사이트 기본 권한(2026-12-15): ask=처음에 묻기(기본), allow=항상 허용. 기본으로 통과한 사이트는 목록에 적지 않는다 */
export type SiteDefault = 'ask' | 'allow'

export class SiteAccess {
  /** 이번만 허용: 탭마다 대화와 사이트. 다른 사이트로 가거나 탭을 닫으면 사라진다 */
  private readonly once = new Map<number, Set<string>>()
  private readonly asking = new Map<string, Promise<boolean>>()
  constructor(private store: Store, private defaults?: Store) {}

  siteDefault(): SiteDefault { return this.defaults?.read() === 'allow' ? 'allow' : 'ask' }
  setSiteDefault(value: SiteDefault): SiteDefault {
    this.defaults?.save(value === 'allow' ? 'allow' : 'ask')
    return this.siteDefault()
  }

  list(): string[] {
    try {
      const value: unknown = JSON.parse(this.store.read() ?? '[]')
      return Array.isArray(value) ? value.filter((site): site is string => typeof site === 'string') : []
    } catch { return [] }
  }
  remove(site: string): string[] {
    const left = this.list().filter(item => item !== site)
    this.store.save(JSON.stringify(left))
    for (const grants of this.once.values()) for (const grant of grants) if (grant.endsWith(`\n${site}`)) grants.delete(grant)
    return left
  }
  /** 탭이 움직였다: 다른 사이트의 이번만 허용을 거둔다 */
  moved(tab: number, address: string): void {
    const site = siteOf(address)?.site
    const grants = this.once.get(tab)
    for (const grant of grants ?? []) if (!site || !grant.endsWith(`\n${site}`)) grants!.delete(grant)
  }
  closed(tab: number): void { this.once.delete(tab) }

  async allowed(tab: number, conversation: string, site: string, ask: () => Promise<SiteAnswer>): Promise<boolean> {
    const grant = `${conversation}\n${site}`
    if (this.siteDefault() === 'allow' || this.list().includes(site) || this.once.get(tab)?.has(grant)) return true
    const key = `${tab}\n${grant}`
    const waiting = this.asking.get(key)
    if (waiting) return waiting
    const answer = ask().then(choice => {
      if (choice === 'always') this.store.save(JSON.stringify([...new Set([...this.list(), site])]))
      else if (choice === 'once') this.once.set(tab, (this.once.get(tab) ?? new Set()).add(grant))
      return choice !== 'deny'
    }).finally(() => this.asking.delete(key))
    this.asking.set(key, answer)
    return answer
  }
}
