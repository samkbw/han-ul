import { EDITOR_CHUNK_BYTES, type Api, type CopyHeader } from '../../../shared/ipc-types'

export function restoredSource(copy: CopyHeader, body: string, disk?: { text: string; version: string }, missing = false) {
  if (disk && copy.baseVersion === disk.version) return { text: disk.text, notice: null }
  return { text: (copy.bom ? '\uFEFF' : '') + body, notice: missing ? 'deleted' as const : 'changed' as const }
}

export class CopyTracker {
  private timer?: ReturnType<typeof setTimeout>
  private running?: Promise<void>
  private revision = 0
  private recorded = 0

  constructor(private record: () => Promise<void>, private report: (error: unknown) => void, private changed: () => void = () => {}) {}

  get pending() { return this.revision !== this.recorded }

  change(immediate = false) {
    this.revision++
    this.changed()
    clearTimeout(this.timer)
    if (this.running) return
    const run = () => { void this.flush().catch(this.report) }
    // VS Code src/vs/workbench/services/workingCopy/common/workingCopyBackupTracker.ts 기본 예약 간격
    if (immediate) run()
    else this.timer = setTimeout(run, 1000)
  }

  flush(): Promise<void> {
    clearTimeout(this.timer)
    if (!this.running && this.pending) {
      this.running = this.drain().finally(() => { this.running = undefined; this.changed() })
    }
    return this.running ?? Promise.resolve()
  }

  private async drain() {
    while (this.pending) {
      const revision = this.revision
      await this.record()
      this.recorded = revision
    }
  }
}

export async function writeCopy(api: Api, header: CopyHeader, snapshot: { read(): string | null }) {
  header.copyId = await api.invoke('copy.begin', header)
  const encoder = new TextEncoder()
  const buffer = new Uint8Array(EDITOR_CHUNK_BYTES)
  let used = 0
  let carry = ''
  for (let part = snapshot.read(); part !== null; part = snapshot.read()) {
    let text = carry + part
    carry = /[\uD800-\uDBFF]$/.test(text) ? text.slice(-1) : ''
    if (carry) text = text.slice(0, -1)
    while (text) {
      const { read, written } = encoder.encodeInto(text, buffer.subarray(used))
      used += written
      text = text.slice(read)
      if (text || used === buffer.length) {
        await api.invoke('copy.append', header.copyId, buffer.subarray(0, used))
        used = 0
      }
    }
  }
  if (used) await api.invoke('copy.append', header.copyId, buffer.subarray(0, used))
  if (carry) await api.invoke('copy.append', header.copyId, encoder.encode(carry))
  await api.invoke('copy.commit', header.copyId)
}

export async function readCopy(api: Api, id: string) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const parts: string[] = []
  let offset = 0
  for (;;) {
    const bytes = await api.invoke('copy.read', id, offset)
    if (!bytes.length) break
    parts.push(decoder.decode(bytes, { stream: true }))
    offset += bytes.length
  }
  parts.push(decoder.decode())
  return parts.join('')
}

export async function confirmModels(
  ids: string[], version: (id: string) => number | undefined,
  ask: (id: string) => Promise<'save' | 'discard' | 'cancel'>,
  save: (id: string) => Promise<boolean>, current: () => boolean,
  changed: () => void
) {
  const discard = new Map<string, number>()
  const saves = new Map<string, number>()
  for (const id of new Set(ids)) {
    const v = version(id)
    if (v === undefined) continue
    if (!current()) return
    const choice = await ask(id)
    if (choice === 'cancel' || !current()) return
    if (choice === 'save') saves.set(id, v)
    else discard.set(id, v)
  }
  for (const [id, v] of saves) {
    if (!current()) return
    if (version(id) !== v) { changed(); return }
    if (!await save(id)) return
  }
  if (!current()) return
  return discard
}
