// 실제 Electron 알림·창 연결
import { t } from '../../shared/i18n'
import { BrowserWindow } from 'electron'
import { OPEN_CONVERSATION_EVENT, type Conversation } from '../../shared/ipc-types'
import type { DB } from '../store/db'
import { getProject } from '../store/projects'
import { getNotificationsEnabled } from '../store/settings'
import { Notifier, type NotifyActivity, type NotifyDeps } from './notifier'
import { showNotice } from './popup'

/** conversations: 열린 대화의 제목·프로젝트(대화 표가 없다: 대화 = 공식 리드 세션) */
export interface NotifyConversations {
  title(id: string): string | undefined
  leadAccount(id: string): { id: string } | undefined
  lastAnswer(id: string): string | undefined
  projectOf(id: string): string | undefined
  currentId(id: string): string
  openConversation(id: string): Conversation | undefined
  notificationActivity(): NotifyActivity
}
/** getWindow: 포커스된(마지막 포커스) 창, windowFor: 그 프로젝트를 보이는 창(여러 창), viewing: 그 창이 지금 보이는 대화 */
export function startNotifier(db: DB, getWindow: () => BrowserWindow | null, conversations: NotifyConversations, windowFor: (projectId: string) => BrowserWindow | undefined = () => undefined, viewing: (win: BrowserWindow) => string | null = () => null, room?: NotifyDeps['room'], tabs?: { open(conversationId: string): boolean; running(conversationId: string): boolean | undefined; seen(conversationId: string): boolean }): Notifier {
  const live = (): BrowserWindow | null => { const w = getWindow(); return w && !w.isDestroyed() ? w : null }
  const accountName = (id: string) => (db.prepare('SELECT name FROM accounts WHERE id=?').get(id) as { name: string } | undefined)?.name
  const notifier = new Notifier({
    enabled: () => getNotificationsEnabled(db),
    seen: conversationId => {
      // 맨 앞에서 보고 있는 한울 창이 그 대화를 보이면 알리지 않는다(미니 창이 앞이어도 다른 창의 작업은 알림)
      const front = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.isFocused() && !w.isMinimized() && w.isVisible())
      if (!front) return false
      if (!conversationId) return true
      const shown = viewing(front)
      return !!shown && conversations.currentId(shown) === conversations.currentId(conversationId)
    },
    activity: () => conversations.notificationActivity(),
    tabRunning: id => tabs?.running(id),
    tabSeen: id => tabs?.seen(id) ?? false,
    show: (note, onClick) => showNotice(note, onClick),
    conversationTitle: id => conversations.title(id) ?? t('common:chat'),
    accountName,
    leadName: id => { const lead = conversations.leadAccount(id); return lead && accountName(lead.id) },
    lastAnswer: id => conversations.lastAnswer(id),
    // 리드 세션 번호 = 대화 번호. 워커 세션은 DB의 워커 줄에서 대화를 찾는다
    conversationOfSession: sessionId => conversations.title(sessionId) !== undefined ? conversations.currentId(sessionId)
      : (db.prepare('SELECT conversation_id AS id FROM sessions WHERE id=? OR provider_session_id=?').get(sessionId, sessionId) as { id: string } | undefined)?.id,
    open: conversationId => {
      if (conversationId && tabs?.open(conversationId)) return
      const current = conversationId ? conversations.currentId(conversationId) : undefined
      const projectId = current ? conversations.projectOf(current) ?? (db.prepare('SELECT project_id AS projectId FROM tasks WHERE conversation_id=? LIMIT 1').get(current) as { projectId: string } | undefined)?.projectId : undefined
      // 그 프로젝트를 보이는 창을 앞으로, 없으면 가장 최근 본창(없으면 새로 만든다)
      const shown = projectId ? windowFor(projectId) : undefined
      const w = shown && !shown.isDestroyed() ? shown : live()
      if (!w) return
      const send = () => {
        if (w.isDestroyed()) return
        if (w.isMinimized()) w.restore()
        w.show(); w.focus()
        if (projectId && current) w.webContents.send(OPEN_CONVERSATION_EVENT, {
          projectId, conversationId: current, conversation: conversations.openConversation(current), project: getProject(db, projectId) ?? undefined
        })
      }
      if (w.webContents.isLoadingMainFrame()) { w.webContents.once('did-finish-load', send); return }
      send()
    },
    room,
    now: () => Date.now(),
    later: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) }
  })
  notifier.start()
  return notifier
}
