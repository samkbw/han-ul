import { t } from '../../shared/i18n'
import { logOp } from '../log'
import type { DB } from '../store/db'
import { readSetting, saveSetting } from '../store/settings'
import { validDay } from '../../shared/scheduleDate'

type Holidays = Record<string, string>
type CachedHolidays = { fetchedAt: number; days: Holidays }

const dayMs = 86_400_000
const retryDelay = 5 * 60_000

export class ScheduleHolidays {
  private readonly pending = new Map<string, Promise<Holidays>>()
  private readonly retryAfter = new Map<string, number>()

  constructor(private readonly db: DB, private readonly request: (url: string, options: RequestInit) => Promise<Response>) {}

  read(country: string, year: number, now = Date.now()): Promise<Holidays> {
    if (!/^[A-Z]{2}$/.test(country) || !Number.isInteger(year) || year < 1000 || year > 9999) return Promise.resolve({})
    const key = 'schedule.holidays.' + country + '.' + year
    const cached = this.cached(key)
    if ((cached && now - cached.fetchedAt < dayMs) || now < (this.retryAfter.get(key) ?? 0)) {
      return Promise.resolve(cached?.days ?? {})
    }
    const existing = this.pending.get(key)
    if (existing) return existing
    const refresh = logOp('schedule', '공휴일 조회 ' + country + ' ' + year, async () => {
      const response = await this.request('https://date.nager.at/api/v3/PublicHolidays/' + year + '/' + country,
        { signal: AbortSignal.timeout(4000), redirect: 'error' })
      if (!response.ok) throw new Error(t('schedule:holidayResponse') + response.status)
      const rows: unknown = await response.json()
      if (!Array.isArray(rows) || rows.length > 1000) throw new Error(t('schedule:holidayError'))
      const days: Holidays = {}
      for (const row of rows) {
        if (!row || row.countryCode !== country || row.global !== true || !validDay(row.date) ||
          !row.date.startsWith(year + '-') || !Array.isArray(row.types) || !row.types.includes('Public')) continue
        const name = typeof row.localName === 'string' && row.localName.trim() ? row.localName : row.name
        if (typeof name !== 'string' || !name.trim() || name.length > 200) continue
        if (!days[row.date]) days[row.date] = name
        else if (!days[row.date].split(' · ').includes(name)) days[row.date] += ' · ' + name
      }
      saveSetting(this.db, key, JSON.stringify({ fetchedAt: now, days }))
      this.retryAfter.delete(key)
      return days
    }).catch(() => {
      this.retryAfter.set(key, now + retryDelay)
      return cached?.days ?? {}
    }).finally(() => this.pending.delete(key))
    this.pending.set(key, refresh)
    return refresh
  }

  private cached(key: string): CachedHolidays | undefined {
    try {
      const entry = JSON.parse(readSetting(this.db, key) ?? 'null') as CachedHolidays | null
      if (entry && Number.isFinite(entry.fetchedAt) && entry.days && typeof entry.days === 'object') return entry
    } catch { /* An invalid cache is replaced on the next successful fetch. */ }
  }
}
