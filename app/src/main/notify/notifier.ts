// 알림 규칙: 언제·무엇을 알릴지만 정한다 (실제 Electron 연결은 electron.ts)
import { t } from '../../shared/i18n'
import { events } from '../events'
import { log } from '../log'
import { permissionRequester } from '../../shared/ipc-types'
import { plainText } from './plainText'

export const COALESCE_MS = 5000
export const BODY_MAX = 80

export interface NotifyActivity {
  leads: number
  workers: number
  questions: number
  queued: number
}

export interface NotifyDeps {
  /** 설정의 "알림 받기" */
  enabled(): boolean
  /** 맨 앞에서 보고 있는 한울 창이 이 대화를 보이고 있으면 true(대화를 모르면 한울 창이 앞에 있는지) */
  seen(conversationId: string | undefined): boolean
  tabSeen?(conversationId: string): boolean
  show(note: { title: string; body: string; urgent?: boolean }, onClick: () => void): boolean
  activity(): NotifyActivity
  /** 고급 모드의 열린 탭이면 그 대화의 진행 상태 */
  tabRunning?(conversationId: string): boolean | undefined
  conversationTitle(id: string): string
  /** 계정 별칭. 모르면 undefined */
  accountName(accountId: string): string | undefined
  /** 대화 리드의 계정 별칭. 모르면 undefined */
  leadName(conversationId: string): string | undefined
  /** 권한 요청의 AI 세션 → 대화. 모르면 undefined */
  conversationOfSession(sessionId: string): string | undefined
  /** 창을 앞으로 꺼내 그 대화를 연다 (대화를 모르면 창만) */
  open(conversationId: string | undefined): void
  /** 메신저 방 대화면 방 정보(제목·방 열기). 아니면 undefined */
  room?(conversationId: string): { title: string; open(): void } | undefined
  now(): number
  later(fn: () => void, ms: number): () => void
}

/** urgent: 다른 작업이 남아 있어도 바로 알린다(실패·질문·권한 요청). task: 끝난 팀원 작업 이름, answer: 이번 턴의 리드 답변(글자만) */
type Item = { conversationId?: string; text: string; task?: string; answer?: string; urgent?: 'failure' | 'question' | 'permission'; permissionId?: string; tabScoped?: true }
type Slot = { last: number; latest?: Item; cancel?: () => void }

export const short = (text: string): string => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > BODY_MAX ? `${one.slice(0, BODY_MAX - 1)}…` : one
}

export class Notifier {
  private slots = new Map<string, Slot>()
  private permissions = new Set<string>()
  private off: (() => void)[] = []
  constructor(private deps: NotifyDeps) {}

  start(): void {
    this.off.push(
      events.on('turn.finished', e => {
        if (e.status === 'cancelled') this.drop(e.conversationId)
        else if (e.status === 'done') {
          const name = this.deps.leadName(e.conversationId) ?? t('notify:team')
          // 답변 글 없이 끝난 턴(/compact 등)은 답변이 아니라 작업이 끝난 것으로 알린다
          const answer = plainText(e.answer ?? '')
          this.push({ conversationId: e.conversationId, text: answer ? t('notify:reply', { name }) : t('notify:taskDone', { worker: name }), answer })
        }
      }),
      events.on('task.finished', e => {
        const who = (e.accountId && this.deps.accountName(e.accountId)) || t('notify:team')
        if (e.status === 'done') this.push({ conversationId: e.conversationId, text: t('notify:taskDone', { worker: who }), task: e.title ?? '' })
        else if (e.status === 'error') this.push({ conversationId: e.conversationId, text: t('notify:taskFailed', { worker: who, task: e.title ?? '' }), urgent: 'failure' })
        else if (e.status === 'question') this.push({ conversationId: e.conversationId, text: t('notify:question', { question: e.question ?? e.title ?? '' }), urgent: 'question' })
      }),
      events.on('permission.requested', r => {
        this.permissions.add(r.id)
        this.push({ conversationId: r.conversationId ?? this.deps.conversationOfSession(r.sessionId),
          text: t('notify:permission', { requester: permissionRequester(r), tool: r.tool }), urgent: 'permission', permissionId: r.id, tabScoped: r.tabScoped })
      }),
      events.on('permission.answered', r => {
        this.permissions.delete(r.id)
        const key = this.permissionKey(r.id)
        this.slots.get(key)?.cancel?.()
        this.slots.delete(key)
      })
    )
  }
  stop(): void {
    this.off.forEach(f => f()); this.off = []
    this.slots.forEach(s => s.cancel?.()); this.slots.clear()
    this.permissions.clear()
  }

  usageSolo(conversationId: string, teammateStopPercent: number): void {
    try {
      if (!this.deps.enabled()) return
      const title = t('notify:solo')
      const body = t('notify:limit', { percent: teammateStopPercent })
      if (this.deps.show({ title, body }, () => this.deps.open(conversationId))) {
        log.info('notify', `shown usage solo conversation=${conversationId}`)
      }
    } catch (e) { log.error('notify', `usage solo failed: ${String(e)}`) }
  }

  private permissionKey = (id: string): string => `permission:${id}`
  private keyOf = (item: Item): string => item.tabScoped && item.permissionId ? this.permissionKey(item.permissionId) : item.conversationId ?? ''
  private seen(item: Item): boolean {
    return item.tabScoped && item.conversationId ? this.deps.tabSeen?.(item.conversationId) ?? false : this.deps.seen(item.conversationId)
  }
  private drop(conversationId: string): void {
    const slot = this.slots.get(conversationId)
    if (!slot) return
    slot.cancel?.(); slot.cancel = undefined; slot.latest = undefined
  }
  private push(item: Item): void {
    try {
      if (!this.deps.enabled() || this.seen(item)) return
      const key = this.keyOf(item), now = this.deps.now()
      const slot = this.slots.get(key) ?? { last: -Infinity }
      this.slots.set(key, slot)
      // 예약된 급한 알림이 뒤의 일반 알림으로 덮여 사라지지 않게 한다
      slot.latest = slot.latest?.urgent && !item.urgent ? slot.latest : item
      if (slot.cancel) return
      // 첫 알림도 다음 타이머에서 보내 완료 이벤트 뒤의 상태 정리와 결과 등록을 기다린다.
      // 급한 알림(실패·질문·권한)은 묶음 대기 없이 바로 보낸다
      const wait = item.urgent ? 0 : Math.max(0, slot.last + COALESCE_MS - now)
      slot.cancel = this.deps.later(() => { slot.cancel = undefined; this.fire(key) }, wait)
    } catch (e) { log.error('notify', `push failed: ${String(e)}`) }
  }
  private fire(key: string): void {
    const slot = this.slots.get(key)
    const item = slot?.latest
    if (!slot || !item) return
    slot.latest = undefined
    if (item.tabScoped) this.slots.delete(key)
    try {
      // 기다리는 사이에 사용자가 돌아왔거나 설정을 껐으면 보내지 않는다
      if (!this.deps.enabled() || this.seen(item)) return
      const { leads, workers, questions, queued } = this.deps.activity()
      const permissions = this.permissions.size
      const counts = [leads && t('notify:lead', { status: leads }), workers && t('notify:worker', { status: workers }), queued && t('notify:queue', { status: queued })].filter(Boolean)
      // 보내기 전에 이미 답한 질문·권한 요청은 알리지 않는다
      if ((item.urgent === 'question' && !questions) || (item.permissionId && !this.permissions.has(item.permissionId))) {
        log.info('notify', `skip answered ${item.urgent} conversation=${item.conversationId ?? '-'}`)
        return
      }
      // 메신저 방 대화는 작업 카드 대신 메시지 카드(방 제목·답 미리보기), 누르면 그 방을 연다
      const room = item.conversationId && !item.tabScoped ? this.deps.room?.(item.conversationId) : undefined
      if (room) {
        const body = item.urgent === 'failure' ? t('notify:noReply')
          : item.urgent === 'question' || item.urgent === 'permission' ? t('notify:attention') : short(item.answer || item.text)
        if (this.deps.show({ title: room.title, body, urgent: !!item.urgent }, () => room.open())) {
          slot.last = this.deps.now()
          log.info('notify', `shown room message conversation=${item.conversationId} urgent=${item.urgent ?? '-'}`)
        }
        return
      }
      // 할 일이 생겼을 때(확인 필요·실패)와 모두 끝났을 때만 알린다. 아직 진행 중인 중간 완료는 알리지 않는다
      const tabRunning = item.conversationId ? this.deps.tabRunning?.(item.conversationId) : undefined
      const waiting = tabRunning === undefined ? questions + permissions > 0 : item.urgent === 'question' || item.urgent === 'permission'
      if (!item.urgent && !waiting && (tabRunning ?? counts.length > 0)) {
        log.info('notify', `skip still running conversation=${item.conversationId ?? '-'} ${counts.join(' · ')}`)
        return
      }
      const title = waiting ? t('notify:attentionIcon')
        : item.urgent === 'failure' ? t('notify:failedIcon') : item.text
      const body = short(!waiting && !item.urgent && item.conversationId
        ? item.task ?? (item.answer || this.deps.conversationTitle(item.conversationId))
        : [item.conversationId && this.deps.conversationTitle(item.conversationId), item.text, item.task].filter(Boolean).join(': '))
      if (this.deps.show({ title, body, urgent: !!item.urgent || waiting }, () => this.deps.open(item.conversationId))) {
        slot.last = this.deps.now()
        log.info('notify', `shown conversation=${item.conversationId ?? '-'} "${title}" leads=${leads} workers=${workers} questions=${questions} permissions=${permissions} queued=${queued}`)
      }
    } catch (e) { log.error('notify', `show failed: ${String(e)}`) }
  }
}
