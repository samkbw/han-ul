// 지금 연 메신저 방의 동작: 완료·다시 열기·새로 열기, 일정 알림 표시와 답장에 붙이기, 완료한 방 줄·긴 방 안내
import { t } from '../../../shared/i18n'
import { distinctAlerts } from '../schedule/work'
import { RemainingWork } from './WorkList'
import { SuggestionCard, type SuggestionLead } from './SuggestionCard'
import type { MessengerSettings, MessengerRoom } from '@shared/messenger'
import { scheduleReply } from '@shared/messenger'
import { api, errText } from '../api'
import { CompletedRoomBar, LongRoomHint, MessengerAlerts, type AlertView } from './RoomParts'
import { useMessengerAlerts } from './useMessenger'
import { completeRoom, reopenRoom, timed } from './roomActions'

export function useRoom({ settings, lead, onProceed, room, setRoom, conversationTitle, preserveRoomOnComplete, onLeave, onContinue, onOpenRoom, onError }: {
  room: MessengerRoom | null; setRoom: (room: MessengerRoom | null) => void; conversationTitle?: string
  preserveRoomOnComplete: boolean
  /** 완료 뒤 목록으로 */
  onLeave: () => void
  /** 결론 한 줄을 넣은 새 방 */
  onContinue: (carry: string) => void
  settings: MessengerSettings | null
  lead: SuggestionLead
  onProceed: (text: string) => Promise<boolean>
  onOpenRoom: (roomId: string) => void
  onError: (m: string) => void
}) {
  const alertData = useMessengerAlerts(room?.id ?? null, onError)
  if (!room) return {}
  const current = alertData?.room.id === room.id ? alertData : null
  room = current?.room ?? room
  const summary = room.kind !== 'chat' && !room.scheduleId
  const forRoom = (items: import('@shared/messenger').MessengerAlert[]) =>
    summary ? items : items.filter(a => a.scheduleId === room.scheduleId && a.scheduleDate === room.scheduleDate)
  const alerts = current && forRoom(current.items)
  const roomId = room.id
  const fail = (e: unknown) => onError(errText(e))
  const continueNew = () => void timed(`새로 열기 room=${room.id}`, () => api.invoke('messenger.continueNew', room.id))
    .then(({ carry }) => onContinue(carry || (conversationTitle ? t('messenger:previousTask', { title: conversationTitle }) : ''))).catch(fail)
  const readOnly = room.completedAt !== null && !room.autoDone && (settings?.readOnly ?? true)
  const onReopen = () => void reopenRoom(room.id).then(setRoom).catch(fail)
  const showAlerts = (view?: AlertView) => <MessengerAlerts alerts={alerts ?? []} summary={summary} archived={!!room.supersededBy}
    view={view} />
  const onComplete = room.completedAt === null ? () => void completeRoom(room.id)
      .then(completed => {
        if (preserveRoomOnComplete || completed.scheduleId) setRoom(completed)
        else { setRoom(null); onLeave() }
      }).catch(fail) : undefined
  return {
    title: room.title ? `📅 ${room.title}` : undefined,
    onComplete,
    onReopen: room.completedAt !== null && !room.supersededBy ? onReopen : undefined,
    intro: !summary && room.kind === 'schedule' && onComplete && alerts?.at(-1)?.actionable && settings
      ? <SuggestionCard key={roomId} roomId={roomId} alertId={alerts.at(-1)!.id} enabled={settings.suggest} lead={lead}
          showAlerts={showAlerts} onComplete={onComplete} onProceed={onProceed} onError={onError} />
      : showAlerts(),
    afterMessages: room.scheduleId && room.completedAt !== null && !room.autoDone && <RemainingWork next />,
    notificationRoom: room.kind !== 'chat',
    prepare: async (text: string) => {
      if (room.kind === 'chat') return text
      const items = distinctAlerts(alerts ?? forRoom((await api.invoke('messenger.alerts', roomId)).items))
      if (items.length) console.info(`[메신저] 답장에 일정 알림 ${items.length}개 붙임 room=${roomId}`)
      return scheduleReply(items, text)
    },
    onSent: () => void timed(`방 활동 기록 room=${room.id}`, () => api.invoke('messenger.touch', room.id)).then(setRoom).catch(fail),
    aboveComposer: settings?.longHint === false || readOnly ? undefined : (userMessages: number) => <LongRoomHint userMessages={userMessages} onContinue={continueNew} />,
    replaceComposer: room.supersededBy ? <div className="messenger-completed">
      <span>{t('messenger:refreshed')}</span><button className="small" onClick={() => onOpenRoom(room!.supersededBy!)}>{t('messenger:openSummary')}</button>
    </div> : readOnly ? <CompletedRoomBar onContinue={continueNew} onReopen={onReopen} /> : undefined
  }
}

/** 새 대화가 만들어지면 방을 잇는다: 대화 없는 일정 방이면 연결, 아니면 새 대화 방 */
export function roomForCreated(room: MessengerRoom | null, projectId: string, conversationId: string): Promise<MessengerRoom> {
  return room && !room.conversationId
    ? timed(`방에 대화 연결 room=${room.id}`, () => api.invoke('messenger.attach', room.id, conversationId))
    : timed(t('messenger:createRoom'), () => api.invoke('messenger.createChat', projectId, conversationId))
}
