// Codex 다음 턴 대기열 (대화별 FIFO, 한울 클라이언트 쪽에서만 관리)
// 근거: 설치된 codex app-server 0.170.0 스키마에는 다음 턴 대기열을 추가·조회·취소하는 요청이 없다.
// thread/queue/changed 알림과 QueuedSubmission 타입만 있고, turn/start는 답하는 중에 호출하면 현재 턴에 합쳐진다(steer 성격).
// 그래서 대기 글은 턴이 끝난 뒤 공식 turn/start로 한 개씩 보낸다. 세션 파일·내부 저장소는 건드리지 않는다.
import type { ImageInput } from '../attachments'
import type { Attachment } from '../../shared/ipc-types'
import { statSync } from 'node:fs'
import { errMsg, log } from '../log'

/** 한 대화에 대기시킬 수 있는 최대 글 수 */
export const FOLLOWUP_MAX = 5

export interface Followup { id: string; text: string; images: ImageInput[]; attachments?: Attachment[]; createdAt: number }
type PendingFollowup = Followup & { imageVersions: Map<string, string> }
const imageVersion = (file: string) => {
  const stat = statSync(file)
  return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
}
export interface FollowupView { id: string; text: string; images: number; status: 'pending' | 'sending' }
export interface FollowupSnapshot { items: FollowupView[]; paused: boolean; error?: string; canSendNow?: boolean }
/** done: 정상 종료 → 다음 글 보냄. error·cancelled: 멈추고 대기 글은 남김(resume으로 이어 보냄). */
export type TurnEnd = 'done' | 'error' | 'cancelled'

export class FollowupError extends Error {
  constructor(readonly code: 'empty' | 'full', message: string) { super(message) }
}

export interface FollowupQueueOptions {
  conversationId: string
  /** 공식 turn/start 호출. 응답이 오면 resolve, 실패하면 reject. 턴 종료 알림은 turnEnded로 받는다. */
  send: (item: Followup) => Promise<void>
  onChange: (snapshot: FollowupSnapshot) => void
  limit?: number
  now?: () => number
}

const newId = () => `fu-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export class FollowupQueue {
  private items: PendingFollowup[] = []
  private sending: PendingFollowup | undefined
  private running = false
  private starting = false
  private endedEarly: TurnEnd | undefined
  private paused = false
  private error: string | undefined
  private readonly limit: number

  constructor(private readonly opts: FollowupQueueOptions) {
    this.limit = opts.limit ?? FOLLOWUP_MAX
  }

  /** 대기 글 추가. 답하는 중이 아니면 바로 보낸다. 첨부는 추가 시점의 복사본을 쓴다. */
  add(text: string, images: ImageInput[] = [], attachments: Attachment[] = []): FollowupView {
    if (!text.trim() && !images.length && !attachments.length) throw new FollowupError('empty', '빈 글은 대기시킬 수 없습니다.')
    if (this.items.length >= this.limit) throw new FollowupError('full', `대기 중인 메시지은 ${this.limit}개까지 가능합니다.`)
    const versions = attachments.filter(a => a.kind === 'image' && !a.dataUrl).map(a => [a.path, imageVersion(a.path)] as const)
    const item: PendingFollowup = { id: newId(), text, images: [...images], ...(attachments.length ? { attachments: attachments.map(attachment => ({ ...attachment })) } : {}), imageVersions: new Map(versions), createdAt: (this.opts.now ?? Date.now)() }
    this.items.push(item)
    log.info('followup', `${this.opts.conversationId} add ${item.id} pending=${this.items.length}`)
    this.emit()
    void this.dispatch()
    return this.view(item, 'pending')
  }

  /** 대기 중인 글만 취소. 이미 보내기 시작한 글은 취소되지 않는다(false). */
  cancel(id: string): boolean {
    const index = this.items.findIndex(i => i.id === id)
    if (index < 0) { log.warn('followup', `${this.opts.conversationId} cancel ${id} skipped: not pending`); return false }
    this.items.splice(index, 1)
    log.info('followup', `${this.opts.conversationId} cancel ${id} pending=${this.items.length}`)
    this.emit()
    return true
  }

  /** 턴이 시작됐음을 알린다(사용자가 보낸 턴 포함). */
  turnStarted(): void { this.running = true }

  /** 턴이 끝났음을 알린다. done이면 다음 대기 글을 보내고, 그 밖이면 멈춘다. */
  turnEnded(end: TurnEnd): void {
    // 글 보내기(turn/start 응답 전)에 턴이 끝나 알림이 먼저 오면, 응답을 받은 뒤 처리한다.
    if (this.starting) { this.endedEarly = end; return }
    this.finish(end)
  }

  /** 멈춘 대기열을 이어서 보낸다. */
  resume(): void {
    if (!this.paused) return
    this.paused = false
    this.error = undefined
    log.info('followup', `${this.opts.conversationId} resume pending=${this.items.length}`)
    this.emit()
    void this.dispatch()
  }

  /** 대화를 닫거나 지울 때 대기 글을 모두 버린다(보내는 중인 글은 그대로 둔다). */
  clear(): void {
    if (!this.items.length) return
    log.info('followup', `${this.opts.conversationId} clear ${this.items.length}`)
    this.items = []
    this.emit()
  }

  snapshot(): FollowupSnapshot {
    const views = [...(this.sending ? [this.view(this.sending, 'sending')] : []), ...this.items.map(i => this.view(i, 'pending'))]
    return { items: views, paused: this.paused, ...(this.error ? { error: this.error } : {}) }
  }

  private finish(end: TurnEnd): void {
    this.running = false
    this.sending = undefined
    if (end !== 'done') {
      this.paused = this.items.length > 0
      this.error = end === 'error' && this.items.length ? '이전 답변이 오류로 끝나 대기 중인 메시지을 멈췄습니다. 이어서 보내거나 취소하세요.' : undefined
      log.info('followup', `${this.opts.conversationId} turn ${end} paused=${this.paused} pending=${this.items.length}`)
      this.emit()
      return
    }
    log.info('followup', `${this.opts.conversationId} turn done pending=${this.items.length}`)
    this.emit()
    void this.dispatch()
  }

  private async dispatch(): Promise<void> {
    if (this.running || this.starting || this.paused || this.items.length === 0) return
    const item = this.items.shift()!
    this.sending = item
    this.running = true
    this.starting = true
    this.emit()
    const t0 = performance.now()
    log.info('followup', `${this.opts.conversationId} send ${item.id} start`)
    try {
      for (const [file, version] of item.imageVersions) {
        if (imageVersion(file) !== version) throw new Error('예약한 사진이 바뀌었습니다. 대기 중인 메시지을 취소하고 다시 첨부해 주세요.')
      }
      const { imageVersions: _imageVersions, ...followup } = item
      await this.opts.send(followup)
      log.info('followup', `${this.opts.conversationId} send ${item.id} done ${Math.round(performance.now() - t0)}ms`)
      this.starting = false
      // 공식 turn/start가 받았으면 대기 목록에서 뺀다: 이제 채팅에는 AI가 돌려준 공식 메시지로 보인다
      if (this.sending === item) { this.sending = undefined; this.emit() }
      const early = this.endedEarly
      this.endedEarly = undefined
      if (early) this.finish(early)
    } catch (e) {
      // 실패한 글은 맨 앞으로 돌려 중복 없이 남기고 대기열을 멈춘다.
      log.error('followup', `${this.opts.conversationId} send ${item.id} error ${Math.round(performance.now() - t0)}ms: ${errMsg(e)}`)
      this.starting = false
      this.endedEarly = undefined
      this.items.unshift(item)
      this.sending = undefined
      this.running = false
      this.paused = true
      this.error = `대기 중인 메시지을 보내지 못했습니다: ${errMsg(e)}`
      this.emit()
    }
  }

  private view(item: Followup, status: FollowupView['status']): FollowupView {
    return { id: item.id, text: item.text, images: item.images.length + (item.attachments?.length ?? 0), status }
  }

  private emit(): void {
    try { this.opts.onChange(this.snapshot()) } catch (e) { log.error('followup', `${this.opts.conversationId} onChange error: ${errMsg(e)}`) }
  }
}
