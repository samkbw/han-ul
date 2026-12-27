import { t } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import { fileAttachment, type ImageInput } from '../attachments'
import { attachmentsFrom } from '../transcript'
import type { RestoredInput } from '../../shared/ipc-types'
import type { FollowupSnapshot } from '../conversation/followups'
import { log, logOp } from '../log'

// QueuedSubmission from codex-cli 0.172.0 generate-json-schema --experimental.
export interface QueuedSubmission { id: string; clientUserMessageId: string; input: { type: string; text?: string; [key: string]: unknown }[]; responsesapiClientMetadata?: Record<string, string> | null }
export class CodexQueue {
  private items: QueuedSubmission[] = []
  private reading: Promise<void> = Promise.resolve()
  private revision = 0
  private starting = false
  private paused = false
  private closed = false
  private changed: () => void = () => undefined
  constructor(private opts: { call: (method: string, params: unknown) => Promise<any>; threadId: () => string; enabled: () => boolean; disable: (error: unknown) => void; idle: () => boolean }) {}
  onChange(handler: () => void): void { this.changed = handler }
  snapshot(): FollowupSnapshot {
    return { paused: this.paused, items: this.items.map(item => {
      const { text, attachments } = this.content(item)
      return { id: item.id, text, images: Math.max(attachments?.length ?? 0, item.input.filter(i => i.type !== 'text').length), status: 'pending' }
    }) }
  }
  private content(item: QueuedSubmission) {
    return attachmentsFrom(item.input.filter(i => i.type === 'text').map(i => i.text ?? '').join('\n'))
  }
  private draft(item: QueuedSubmission): RestoredInput {
    const { text, attachments = [] } = this.content(item)
    const files = attachments.map(a => fileAttachment(a.path))
    const images = files.filter(a => a.kind === 'image')
    for (const input of item.input) {
      if (input.type === 'text') continue
      if (input.type === 'localImage' && typeof input.path === 'string') {
        if (!files.some(a => a.path === input.path)) files.push(fileAttachment(input.path))
      } else if (input.type === 'image' && typeof input.url === 'string') {
        if (images.shift()) continue
        if (!input.url.startsWith('data:image/png;base64,')) throw new Error(t('ai:restoreImage'))
        files.push({ path: '', name: t('ai:pastedImage'), kind: 'image', size: Buffer.from(input.url.split(',')[1], 'base64').length, dataUrl: input.url, thumbnail: input.url })
      } else throw new Error(t('ai:restoreAttachment'))
    }
    return { text, attachments: files }
  }
  setPaused(paused: boolean): void {
    if (this.paused === paused) return
    this.paused = paused
    this.changed()
  }
  private update(items: QueuedSubmission[]): void {
    this.revision++
    this.items = items
    this.changed()
  }
  private async call(method: string, params: Record<string, unknown>): Promise<any> {
    if (!this.opts.enabled() || this.closed) return
    try { return await logOp('codex-queue', method, async () => {
      try { return await this.opts.call(method, { threadId: this.opts.threadId(), ...params }) }
      catch (e) {
        // Another official client may consume an item after our list response.
        if (method === 'thread/queue/start' && /queued submission not found/i.test(String(e))) {
          log.info('codex-queue', 'queued item already consumed'); return {}
        }
        throw e
      }
    }) }
    catch (e) {
      if ((e as { code?: number }).code === -32601 || /unknown variant|method not found|unsupported|experimental/i.test(String(e))) {
        this.opts.disable(e); this.update([]); return
      }
      throw e
    }
  }
  refresh(): Promise<void> {
    this.reading = this.reading.catch(() => undefined).then(async () => {
      if (!this.opts.enabled() || this.closed) return
      const revision = this.revision
      const items: QueuedSubmission[] = []
      let cursor: string | null = null
      do {
        const page = await this.call('thread/queue/list', cursor ? { cursor } : {})
        if (!page) return
        items.push(...page.data); cursor = page.nextCursor ?? null
      } while (cursor)
      if (revision === this.revision && !this.closed) this.update(items)
    })
    return this.reading
  }
  async add(text: string, images: ImageInput[] = []): Promise<boolean> {
    const result = await this.call('thread/queue/add', { clientUserMessageId: randomUUID(), input: [{ type: 'text', text, text_elements: [] }, ...images.map(i => ({ type: 'image', url: `data:${i.mediaType};base64,${i.data}` }))] })
    if (!result) return false
    // 공식 대조(2026-12-15): Codex webview.asar 448563.52dbe3f1e8.js:51 — add 응답의 항목을 즉시 대기 목록에 표시한다.
    const item: QueuedSubmission | undefined = result.queuedSubmission
    if (item && !this.closed && !this.items.some(existing => existing.id === item.id)) this.update([...this.items, item])
    void this.refresh().catch(e => log.warn('codex-queue', `list refresh after accepted add: ${String(e)}`))
    return true
  }
  async delete(id: string, edit = false): Promise<RestoredInput | undefined> {
    if (!this.opts.enabled() || this.closed) return
    const item = this.items.find(entry => entry.id === id)
    if (!item) throw new Error(t('ai:queueMissing'))
    const draft = edit ? this.draft(item) : undefined
    const result = await this.call('thread/queue/delete', { queuedSubmissionId: id })
    if (!result) return
    if (!result.deleted) throw new Error(t('ai:deleteQueued'))
    if (!this.closed) this.update(this.items.filter(entry => entry.id !== id))
    return draft
  }
  // 공식 webview.asar 785732…js:1629874 — 실행 중에는 steer 성공 후 삭제, 유휴 상태에서는 start.
  async sendNow(id: string, steer: (item: QueuedSubmission) => Promise<void>) {
    if (!this.opts.enabled() || this.closed) return
    const item = this.items.find(entry => entry.id === id)
    if (!item) throw new Error(t('ai:queueMissing'))
    if (this.opts.idle()) {
      const result = await this.call('thread/queue/start', { queuedSubmissionId: id })
      if (result?.turn && !this.closed) this.update(this.items.filter(entry => entry.id !== id))
      return
    }
    await steer(item)
    if (this.items.some(entry => entry.id === id && entry.clientUserMessageId === item.clientUserMessageId)) await this.delete(id)
  }
  // 공식 대조(2026-12-15): Codex webview.asar 448563.52dbe3f1e8.js:51 — 사용자가 재개하면 첫 항목만 start하고, 응답 뒤 그 항목을 제거한다.
  async resume(): Promise<void> {
    if (!this.paused || this.starting || this.closed || !this.opts.enabled() || !this.opts.idle()) return
    this.starting = true
    try {
      await this.refresh()
      const id = this.items[0]?.id
      if (this.paused && !this.closed && this.opts.idle() && id) {
        const result = await this.call('thread/queue/start', { queuedSubmissionId: id })
        if (result?.turn && !this.closed) this.update(this.items.filter(item => item.id !== id))
        await this.refresh()
      }
    } catch (e) { log.warn('codex-queue', `start error: ${String(e)}`) }
    finally { this.starting = false }
  }
  close(): void { this.closed = true }
}
