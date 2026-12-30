import type { ScheduleNotice } from '../../shared/schedule'
import { log, logOpSync } from '../log'
import { occurrenceKey } from './occurrences'
import { reminderPlan } from './reminders'
import type { ScheduleRepository } from './repository'
import { summaryItems, summaryTime } from './summary'

export class ScheduleScheduler {
  private timer?: ReturnType<typeof setTimeout>
  private running = false
  private startup = false

  constructor(private repo: ScheduleRepository, private notify: (notices: ScheduleNotice[]) => void, private changed: () => void,
    private notifySummary?: (notice: ScheduleNotice, now: number, scheduled: boolean) => void) {}

  start(): void {
    if (this.running) return
    this.running = true
    this.startup = true
    this.refresh()
  }

  stop(): void {
    this.running = false
    clearTimeout(this.timer)
    log.info('schedule', '알림 예약기 종료')
  }

  refresh(): void {
    if (!this.running) { this.changed(); return }
    clearTimeout(this.timer)
    let delay = 60_000
    try {
      delay = logOpSync('schedule', '일정 알림 확인·예약', () => this.tick())
    } catch (error) {
      log.error('schedule', `일정 알림 예약 실패, 1분 뒤 다시 시도: ${String(error)}`)
    }
    this.timer = setTimeout(() => this.refresh(), delay)
  }

  private tick(): number {
    const now = Date.now()
    const settings = this.repo.settings()
    const items = this.repo.schedules()
    const states = this.repo.states()
    const state = (id: string, day: string) => states.get(occurrenceKey(id, day))
    const cursor = this.repo.cursor()
    const summary = summaryTime(settings.summaryTimes, cursor, now)
    const { next, due, checks } = reminderPlan(items, cursor > now ? now - 1 : cursor, now, state)
    const latestChecks = this.repo.latestChecks()
    // 최신 회차에 답한 뒤 오래된 회차가 다시 알림 줄에 올라오지 않게 한다.
    const currentChecks = settings.notifications === false ? [] : checks.filter(({ items: [item] }) => item.date >= (latestChecks.get(item.id) ?? ''))
    if (this.notifySummary && settings.notifications !== false && (this.startup || summary.dueAt !== undefined)) {
      const grouped = summaryItems(items, states, now, settings, this.repo.progress())
      if (grouped.length) this.notifySummary({ key: `summary:${now}`, kind: 'summary', items: grouped }, now, summary.dueAt !== undefined)
    }
    this.repo.db.transaction(() => {
      const activeChecks = new Set(currentChecks.map(check => check.key))
      for (const notice of this.repo.notices()) {
        if (settings.notifications === false || notice.kind === 'check' && !activeChecks.has(notice.key)) this.repo.dismiss(notice.key)
      }
      for (const notice of [...(settings.notifications === false ? [] : due), ...currentChecks]) this.repo.enqueue(notice, notice.items[0].date)
      this.repo.setCursor(now)
    })()
    this.changed()
    const pending = this.repo.notices(true)
    if (pending.length) {
      this.notify(pending)
      this.repo.presented(pending)
    }
    this.startup = false
    return Math.max(1, Math.min(next, summary.next) - Date.now())
  }
}
