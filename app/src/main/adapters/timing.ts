import { AsyncLocalStorage } from 'node:async_hooks'
import { log } from '../log'
export class TurnTiming {
  private start = performance.now()
  readonly marks: Record<string, number> = { send: 0 }
  constructor(private label: string) { log.info('timing', `${label} send 0ms`) }
  mark(stage: string): void {
    if (this.marks[stage] !== undefined) return
    const ms = Math.round(performance.now() - this.start)
    this.marks[stage] = ms
    log.info('timing', `${this.label} ${stage} ${ms}ms`)
  }
}
export const turnTiming = new AsyncLocalStorage<TurnTiming>()
