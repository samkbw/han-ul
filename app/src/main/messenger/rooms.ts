// 메신저 방 저장소: 방(대화·일정)과 일정 알림 메시지, 완료·자동 정리, 메신저 설정(PLAN 메신저 방·설정 2026-12-13)
import { t } from '../../shared/i18n'
import { createHash, randomUUID } from 'node:crypto'
import { localDay } from '../../shared/scheduleDate'
import type { DB } from '../store/db'
import { readSetting, saveSetting } from '../store/settings'
import { log, logOpSync } from '../log'
import { RECOMMENDED_MESSENGER_SETTINGS, type MessengerAlert, type MessengerRoom, type MessengerSettings } from '../../shared/messenger'

const DAY = 24 * 60 * 60 * 1000
const ROOM_COLUMNS = `id, CASE WHEN summary_signature IS NULL THEN kind ELSE 'summary' END AS kind,
 project_id AS projectId, conversation_id AS conversationId, schedule_id AS scheduleId, title,
 created_at AS createdAt, last_active_at AS lastActiveAt, completed_at AS completedAt, auto_done AS autoDone, reopened, unread, superseded_by AS supersededBy`
type RoomRow = Omit<MessengerRoom, 'autoDone' | 'reopened'> & { autoDone: number; reopened: number }
const toRoom = (row: RoomRow): MessengerRoom => ({ ...row, autoDone: !!row.autoDone, reopened: !!row.reopened })

export interface ScheduleAlertInput { endReminder?: boolean; scheduleId: string; date: string; title: string; body: string; summaryGroup?: MessengerAlert['summaryGroup'] }

export class MessengerRooms {
  constructor(private db: DB) {}

  settings(): MessengerSettings {
    const days = Number(readSetting(this.db, 'messenger.autoTidyDays'))
    const readOnly = readSetting(this.db, 'messenger.readOnly')
    const longHint = readSetting(this.db, 'messenger.longHint')
    return {
      suggest: readSetting(this.db, 'messenger.suggest') === '1',
      useLast: readSetting(this.db, 'messenger.useLast') !== '0',
      leadAccount: readSetting(this.db, 'messenger.leadAccount') ?? '',
      readOnly: readOnly === undefined ? RECOMMENDED_MESSENGER_SETTINGS.readOnly : readOnly === '1',
      autoTidyDays: readSetting(this.db, 'messenger.autoTidyDays') !== undefined && Number.isSafeInteger(days) && days >= 0 ? days : RECOMMENDED_MESSENGER_SETTINGS.autoTidyDays,
      longHint: longHint === undefined ? RECOMMENDED_MESSENGER_SETTINGS.longHint : longHint === '1'
    }
  }
  saveSettings(patch: Partial<MessengerSettings>): MessengerSettings {
    if (!patch || typeof patch !== 'object') throw new Error(t('messenger:invalidSettings'))
    if (patch.autoTidyDays !== undefined && (!Number.isSafeInteger(patch.autoTidyDays) || patch.autoTidyDays < 0 || patch.autoTidyDays > 3650))
      throw new Error(t('messenger:invalidTidyDays'))
    if (patch.readOnly !== undefined) saveSetting(this.db, 'messenger.readOnly', patch.readOnly ? '1' : '0')
    if (patch.autoTidyDays !== undefined) saveSetting(this.db, 'messenger.autoTidyDays', String(patch.autoTidyDays))
    if (patch.longHint !== undefined) saveSetting(this.db, 'messenger.longHint', patch.longHint ? '1' : '0')
    if (patch.suggest !== undefined) saveSetting(this.db, 'messenger.suggest', patch.suggest ? '1' : '0')
    if (patch.useLast !== undefined) saveSetting(this.db, 'messenger.useLast', patch.useLast ? '1' : '0')
    if (typeof patch.leadAccount === 'string') saveSetting(this.db, 'messenger.leadAccount', patch.leadAccount)
    const next = this.settings()
    log.info('messenger', `설정 저장 readOnly=${next.readOnly} autoTidyDays=${next.autoTidyDays} longHint=${next.longHint}`)
    return next
  }

  room(id: string): MessengerRoom {
    const row = this.db.prepare(`SELECT ${ROOM_COLUMNS} FROM messenger_rooms WHERE id=?`).get(id) as RoomRow | undefined
    if (!row) throw new Error(t('messenger:roomMissing'))
    return toRoom(row)
  }
  /** 목록을 읽을 때 자동 정리도 한다 */
  rooms(projectId: string, now = Date.now()): MessengerRoom[] {
    this.autoTidy(now)
    return (this.db.prepare(`SELECT ${ROOM_COLUMNS},
      (SELECT COALESCE(NULLIF(TRIM(a.body), ''), a.title) FROM messenger_alerts a
        WHERE a.room_id=r.id ORDER BY a.created_at DESC, a.rowid DESC LIMIT 1) AS alertPreview
      FROM messenger_rooms r WHERE project_id=?`).all(projectId) as (RoomRow & { alertPreview: string | null })[])
      .map(({ alertPreview, ...row }) => alertPreview == null ? toRoom(row) : { ...toRoom(row), preview: alertPreview })
  }
  alerts(roomId: string): MessengerAlert[] {
    return (this.db.prepare(`SELECT a.id, a.room_id AS roomId, a.schedule_id AS scheduleId, a.schedule_date AS scheduleDate, a.title, a.body,
      a.created_at AS createdAt, a.delivered, a.summary_group AS summaryGroup,
      EXISTS (SELECT 1 FROM messenger_rooms r WHERE r.project_id = (SELECT project_id FROM messenger_rooms WHERE id=a.room_id)
        AND r.schedule_id=a.schedule_id AND r.schedule_date=a.schedule_date AND r.completed_at IS NULL AND r.conversation_id IS NOT NULL) AS started,
      CASE WHEN s.id IS NULL OR (s.repeat='once' AND s.date<>a.schedule_date) THEN 'deleted'
        WHEN s.dropped_at IS NOT NULL THEN 'dropped' ELSE st.state END AS status,
      s.id IS NOT NULL AND (s.repeat<>'once' OR s.date=a.schedule_date) AND s.dropped_at IS NULL
        AND (st.state IS NULL OR st.state='later') AS actionable
      FROM messenger_alerts a LEFT JOIN schedules s ON s.id=a.schedule_id
      LEFT JOIN schedule_occurrence_states st ON st.schedule_id=a.schedule_id AND st.date=a.schedule_date
      WHERE a.room_id=? ORDER BY a.created_at`).all(roomId) as
      (Omit<MessengerAlert, 'delivered' | 'started' | 'actionable'> & { delivered: number; started: number; actionable: number })[])
      .map(row => ({ ...row, delivered: !!row.delivered, started: !!row.started, actionable: !!row.actionable }))
  }

  endReminder(roomId: string) {
    const value = readSetting(this.db, 'messenger.endReminder:' + roomId)
    return value === undefined ? undefined : value === '1'
  }

  createChat(projectId: string, conversationId: string, now = Date.now()): MessengerRoom {
    if (!projectId || !conversationId) throw new Error(t('messenger:invalidChat'))
    const found = this.db.prepare('SELECT id FROM messenger_rooms WHERE conversation_id=?').get(conversationId) as { id: string } | undefined
    if (found) return this.room(found.id)
    const id = randomUUID()
    this.db.prepare(`INSERT INTO messenger_rooms(id,kind,project_id,conversation_id,created_at,last_active_at) VALUES(?,'chat',?,?,?,?)`).run(id, projectId, conversationId, now, now)
    log.info('messenger', `대화 방 만듦 room=${id} conversation=${conversationId}`)
    return this.room(id)
  }
  /** 일정 알림: 완료하지 않은 그 일정의 방이 있으면 메시지로 붙이고 맨 위로, 없으면 새 방 */
  addScheduleAlert(projectId: string, input: ScheduleAlertInput, now = Date.now(), forWork = false): string {
    return logOpSync('messenger', `일정 알림 방에 넣기 schedule=${input.scheduleId} date=${input.date}`, () => this.db.transaction(() => {
      const open = this.db.prepare(`SELECT id FROM messenger_rooms r WHERE kind='schedule' AND project_id=? AND schedule_id=? AND completed_at IS NULL
        AND (schedule_date=? OR schedule_date IS NULL AND EXISTS (
          SELECT 1 FROM messenger_alerts a WHERE a.room_id=r.id AND a.schedule_date=?))
        ORDER BY last_active_at DESC LIMIT 1`).get(projectId, input.scheduleId, input.date, input.date) as { id: string } | undefined
      if (open && forWork) return open.id
      let roomId = open?.id
      if (roomId) this.db.prepare('UPDATE messenger_rooms SET last_active_at=?, title=?, schedule_date=? WHERE id=?').run(now, input.title, input.date, roomId)
      else {
        roomId = randomUUID()
        this.db.prepare(`INSERT INTO messenger_rooms(id,kind,project_id,schedule_id,schedule_date,title,created_at,last_active_at) VALUES(?,'schedule',?,?,?,?,?,?)`)
          .run(roomId, projectId, input.scheduleId, input.date, input.title, now, now)
      }
      if (input.endReminder !== undefined) saveSetting(this.db, 'messenger.endReminder:' + roomId, input.endReminder ? '1' : '0')
      this.db.prepare('INSERT INTO messenger_alerts(id,room_id,schedule_id,schedule_date,title,body,created_at,summary_group) VALUES(?,?,?,?,?,?,?,?)')
        .run(randomUUID(), roomId, input.scheduleId, input.date, input.title, input.body, now, input.summaryGroup ?? null)
      log.info('messenger', `일정 알림 ${open ? '기존 방에 붙임' : '새 방'} room=${roomId}`)
      return roomId
    })())
  }
  addSummary(projectId: string, title: string, inputs: ScheduleAlertInput[], signature: string, now: number): string | undefined {
    return logOpSync('messenger', '일정 안내 방 기록', () => this.db.transaction(() => {
      const fingerprint = createHash('sha256').update(signature).digest('hex')
      const last = this.db.prepare(`SELECT id,summary_signature AS signature,created_at AS createdAt FROM messenger_rooms
        WHERE project_id=? AND summary_signature IS NOT NULL AND superseded_by IS NULL ORDER BY created_at DESC LIMIT 1`)
        .get(projectId) as { id: string; signature: string; createdAt: number } | undefined
      if (last?.signature === fingerprint && localDay(last.createdAt) === localDay(now)) return undefined
      const id = randomUUID()
      this.db.prepare(`INSERT INTO messenger_rooms(id,kind,project_id,title,summary_signature,created_at,last_active_at) VALUES(?,'schedule',?,?,?,?,?)`)
        .run(id, projectId, title, fingerprint, now, now)
      const insert = this.db.prepare('INSERT INTO messenger_alerts(id,room_id,schedule_id,schedule_date,title,body,created_at,summary_group) VALUES(?,?,?,?,?,?,?,?)')
      for (const input of inputs) insert.run(randomUUID(), id, input.scheduleId, input.date, input.title, input.body, now, input.summaryGroup ?? null)
      if (last) this.db.prepare('UPDATE messenger_rooms SET superseded_by=?,completed_at=COALESCE(completed_at,?),unread=0,auto_done=0 WHERE id=?').run(id, now, last.id)
      return id
    })())
  }
  /** 안 읽음 하나 더(보고 있지 않은 방에 새 일정 알림·AI 답이 왔을 때) */
  addUnread(roomId: string): void {
    this.db.prepare('UPDATE messenger_rooms SET unread=unread+1 WHERE id=?').run(roomId)
    log.info('messenger', `안 읽음 +1 room=${roomId}`)
  }
  /** 방을 열면 안 읽음을 지운다. 바뀌었으면 true */
  markRead(roomId: string): boolean {
    const changed = this.db.prepare('UPDATE messenger_rooms SET unread=0 WHERE id=? AND unread>0').run(roomId).changes > 0
    if (changed) log.info('messenger', `안 읽음 지움 room=${roomId}`)
    return changed
  }
  /** 대화의 방(없으면 undefined) */
  roomOfConversation(conversationId: string): string | undefined {
    return (this.db.prepare('SELECT id FROM messenger_rooms WHERE conversation_id=?').get(conversationId) as { id: string } | undefined)?.id
  }
  /** 완료하지 않은 방의 안 읽음 합(트레이·작업표시줄 배지) */
  unreadTotal(): number {
    return (this.db.prepare('SELECT COALESCE(SUM(unread),0) AS n FROM messenger_rooms WHERE completed_at IS NULL').get() as { n: number }).n
  }
  /** 답장으로 대화가 생긴 방에 대화를 잇는다. 함께 보낸 알림은 전달한 것으로 기록 */
  attach(roomId: string, conversationId: string, now = Date.now()): MessengerRoom {
    this.room(roomId)
    this.db.prepare('UPDATE messenger_rooms SET conversation_id=? WHERE id=?').run(conversationId, roomId)
    log.info('messenger', `방에 대화 연결 room=${roomId} conversation=${conversationId}`)
    return this.touch(roomId, now)
  }
  /** 방에 글을 쓰면 맨 위로. 완료했던 방(계속 쓰기·자동 정리)은 다시 연다 */
  touch(roomId: string, now = Date.now()): MessengerRoom {
    const room = this.room(roomId)
    this.db.transaction(() => {
      this.db.prepare(`UPDATE messenger_rooms SET last_active_at=?, completed_at=NULL, auto_done=0, reopened=CASE WHEN completed_at IS NOT NULL AND auto_done=0 THEN 1 ELSE reopened END WHERE id=? AND superseded_by IS NULL`).run(now, roomId)
      this.db.prepare('UPDATE messenger_alerts SET delivered=1 WHERE room_id=?').run(roomId)
    })()
    if (room.completedAt !== null) log.info('messenger', `글을 써서 방 다시 열림 room=${roomId} auto=${room.autoDone}`)
    return this.room(roomId)
  }
  /** [완료]: 일정 방은 모인 회차도 모두 완료로 표시한다 */
  complete(roomId: string, markComplete: (scheduleId: string, date: string) => void, now = Date.now()): MessengerRoom {
    const room = this.room(roomId)
    this.db.prepare('UPDATE messenger_rooms SET completed_at=?, auto_done=0 WHERE id=?').run(now, roomId)
    if (room.kind === 'schedule') {
      const done = new Set<string>()
      for (const alert of this.alerts(roomId)) {
        if (!alert.actionable) continue
        const key = `${alert.scheduleId}\n${alert.scheduleDate}`
        if (done.has(key)) continue
        done.add(key)
        try { markComplete(alert.scheduleId, alert.scheduleDate) }
        catch (e) { log.warn('messenger', `일정 회차 완료 표시 실패 schedule=${alert.scheduleId} date=${alert.scheduleDate}: ${e instanceof Error ? e.message : String(e)}`) }
      }
    }
    log.info('messenger', `방 완료 room=${roomId}`)
    return this.room(roomId)
  }
  reopen(roomId: string, now = Date.now()): MessengerRoom {
    if (this.room(roomId).supersededBy) throw new Error(t('messenger:newSummary'))
    this.db.prepare('UPDATE messenger_rooms SET completed_at=NULL, auto_done=0, reopened=1, last_active_at=? WHERE id=?').run(now, roomId)
    log.info('messenger', `방 다시 열기 room=${roomId}`)
    return this.room(roomId)
  }
  /** [새로 열기]: 결론 한 줄만 넘긴다(AI를 쓰지 않고 방 제목·마지막 알림 제목으로) */
  continueNew(roomId: string): { projectId: string; carry: string } {
    const room = this.room(roomId)
    const last = this.db.prepare('SELECT title FROM messenger_alerts WHERE room_id=? ORDER BY created_at DESC LIMIT 1').get(roomId) as { title: string } | undefined
    const title = last?.title ?? room.title
    return { projectId: room.projectId, carry: title ? t('messenger:previousTask', { title }) : '' }
  }
  /** 정한 날 수 동안 손대지 않은 방을 완료 칸으로(자동 정리 표시, 일정 회차는 완료로 기록하지 않음) */
  autoTidy(now = Date.now()): number {
    const days = this.settings().autoTidyDays
    if (!days) return 0
    const changes = this.db.prepare('UPDATE messenger_rooms SET completed_at=?, auto_done=1 WHERE completed_at IS NULL AND last_active_at < ?').run(now, now - days * DAY).changes
    if (changes) log.info('messenger', `자동 정리 ${changes}개 (${days}일)`)
    return changes
  }
  rekey(from: string, to: string): void {
    const changes = this.db.prepare('UPDATE messenger_rooms SET conversation_id=? WHERE conversation_id=?').run(to, from).changes
    if (changes) log.info('messenger', `대화 번호 바뀜 ${from} -> ${to} 방 ${changes}개`)
  }
  removeConversation(conversationId: string): void {
    const changes = this.db.prepare('DELETE FROM messenger_rooms WHERE conversation_id=?').run(conversationId).changes
    if (changes) log.info('messenger', `대화 보관으로 방 지움 conversation=${conversationId}`)
  }
}
