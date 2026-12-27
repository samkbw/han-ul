import { t } from '../../../shared/i18n'
import type { MessengerRoom } from '@shared/messenger'
import { api, errText } from '../api'

export async function timed<T>(name: string, run: () => Promise<T>): Promise<T> {
  const started = performance.now()
  console.info(`[메신저] ${name} 시작`)
  try {
    const result = await run()
    console.info(`[메신저] ${name} 완료 ${Math.round(performance.now() - started)}ms`)
    return result
  } catch (e) {
    console.warn(`[메신저] ${name} 오류 ${Math.round(performance.now() - started)}ms`, errText(e))
    throw e
  }
}

/** 같은 방 창이 열려 있으면 본체가 그 창을 앞으로 가져온다. */
export function openRoomWindow(id: string): Promise<void> {
  return timed(`새 창으로 열기 room=${id}`, () => api.invoke('window.openRoom', id))
}

export function completeRoom(id: string): Promise<MessengerRoom> {
  return timed(`완료 처리 room=${id}`, () => api.invoke('messenger.complete', id))
}

export function reopenRoom(id: string): Promise<MessengerRoom> {
  return timed(`다시 열기 room=${id}`, () => api.invoke('messenger.reopen', id))
}

export function roomCompletionAction(room: MessengerRoom) {
  return room.completedAt === null
    ? { label: t('messenger:complete'), run: () => completeRoom(room.id) }
    : { label: t('messenger:reopen'), run: () => reopenRoom(room.id) }
}
