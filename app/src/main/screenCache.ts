import type { Account } from './adapters/types'
import { log } from './log'

type Owner = Pick<Account, 'id' | 'provider'>
export type ScreenResult<T> = { view: T; saved: T | null }
type ReadOptions = { available?: boolean; force?: boolean }
type Slot<T> = { id: string; value?: T; pending?: Promise<T> }

export class ScreenCache<T extends object> {
  private slots = new Map<string, Slot<T>>()
  constructor(private label: string) {}

  private key(acc: Owner, cwd: string, available: boolean) {
    return JSON.stringify([acc.provider, acc.id, cwd, available])
  }

  peek(acc: Owner, cwd: string, available = false): T | null {
    const value = this.slots.get(this.key(acc, cwd, available))?.value
    if (value) log.info(this.label, 'cached screen')
    return value ?? null
  }

  clear(id: string) {
    for (const [key, slot] of this.slots) if (slot.id === id) this.slots.delete(key)
  }

  read(acc: Owner, cwd: string, load: (previous: T | undefined) => Promise<ScreenResult<T>>, { available = false, force }: ReadOptions = {}): Promise<T> {
    const key = this.key(acc, cwd, available)
    const previous = this.slots.get(key)
    if (!force && previous?.pending) {
      log.info(this.label, 'shared screen request')
      return previous.pending
    }
    // Detached slots cannot publish after replacement or logout.
    const slot: Slot<T> = { id: acc.id, value: previous?.value }
    this.slots.set(key, slot)
    const start = Date.now()
    log.info(this.label, 'screen start')
    slot.pending = Promise.resolve().then(() => load(slot.value)).then(({ view, saved }) => {
      if (saved) slot.value = saved
      log.info(this.label, 'screen complete ' + (Date.now() - start) + 'ms')
      return view
    }, error => {
      log.warn(this.label, 'screen failed ' + (Date.now() - start) + 'ms')
      throw error
    }).finally(() => {
      slot.pending = undefined
      if (!slot.value && this.slots.get(key) === slot) this.slots.delete(key)
    })
    return slot.pending
  }
}
