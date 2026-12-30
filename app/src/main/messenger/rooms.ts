// 메신저 방 저장소: 방(대화·일정)과 일정 알림 메시지, 완료·자동 정리, 메신저 설정(PLAN 메신저 방·설정 2026-12-13)
import { t } from '../../shared/i18n'
import { createHash, randomUUID } from 'node:crypto'
import { localDay } from '../../shared/scheduleDate'
import type { ScheduleRepository } from '../schedule/repository'
import type { DB } from '../store/db'
import { readSetting, saveSetting } from '../store/settings'
import { log, logOpSync } from '../log'
import { RECOMMENDED_MESSENGER_SETTINGS, type MessengerAlert, type MessengerRoom, type MessengerSettings } from '../../shared/messenger'

const DAY = 24 * 60 * 60 * 1000
const ROOM_COLUMNS = `id, CASE WHEN summary_signature IS NULL THEN kind ELSE 'summary' END AS kind,
 project_id AS projectId, conversation_id AS conversationId, schedule_id AS scheduleId, schedule_date AS scheduleDate, title,
 created_at AS createdAt, last_active_at AS lastActiveAt, completed_at AS completedAt, auto_done AS autoDone, reopened, unread, superseded_by AS supersededBy`
type RoomRow = Omit<MessengerRoom, 'autoDone' | 'reopened'> & { autoDone: number; reopened: number }
const toRoom = (row: RoomRow): MessengerRoom => ({ ...row, autoDone: !!row.autoDone, reopened: !!row.reopened })

export interface ScheduleAlertInput { overdueCount?: number; endReminder?: boolean; scheduleId: string; date: string; title: string; body: string; summaryGroup?: MessengerAlert['summaryGroup'] }

export function completeRoom(db: DB, roomId: string, now: number): void {
  db.prepare('UPDATE messenger_rooms SET completed_at=?, auto_done=0 WHERE id=?').run(now, roomId)
}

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
  alerts(roomId: string, waiting?: (id: string) => boolean, working?: (id: string) => boolean): MessengerAlert[] {
    return (this.db.prepare(`SELECT a.id, a.room_id AS roomId, a.schedule_id AS scheduleId, a.schedule_date AS scheduleDate, a.title, a.body,
      a.created_at AS createdAt, a.delivered, a.summary_group AS summaryGroup,
      a.overdue_count AS overdueCount, p.room_id AS workRoomId, r.conversation_id AS conversationId, p.schedule_id IS NOT NULL AS started,
      CASE WHEN s.id IS NULL OR (s.repeat='once' AND s.date<>a.schedule_date) THEN 'deleted'
        WHEN s.dropped_at IS NOT NULL THEN 'dropped' ELSE st.state END AS status,
      s.id IS NOT NULL AND (s.repeat<>'once' OR s.date=a.schedule_date) AND s.dropped_at IS NULL
        AND (st.state IS NULL OR st.state='later') AS actionable
      FROM messenger_alerts a LEFT JOIN schedules s ON s.id=a.schedule_id
      LEFT JOIN schedule_progress p ON p.schedule_id=a.schedule_id AND p.date=a.schedule_date
      LEFT JOIN messenger_rooms r ON r.id=p.room_id
      LEFT JOIN schedule_occurrence_states st ON st.schedule_id=a.schedule_id AND st.date=a.schedule_date
      WHERE a.room_id=? ORDER BY a.created_at`).all(roomId) as
      (Omit<MessengerAlert, 'delivered' | 'started' | 'actionable'> & { conversationId: string | null; delivered: number; started: number; actionable: number })[])
      .map(({ conversationId, ...row }) => ({ ...row,
        waiting: !!conversationId && !!waiting?.(conversationId), working: !!conversationId && !!working?.(conversationId),
        delivered: !!row.delivered, started: !!row.started, actionable: !!row.actionable }))
  }

  endReminder(roomId: string, alertId?: string) {
    if (alertId) {
      const alert = this.db.prepare('SELECT end_reminder AS flag FROM messenger_alerts WHERE room_id=? AND id=?').get(roomId, alertId) as { flag: number | null } | undefined
      if (alert?.flag != null) return !!alert.flag
    }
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
  private unused(projectId: string) {
    return this.db.prepare(`SELECT id,summary_signature AS signature FROM messenger_rooms
      WHERE project_id=? AND kind='schedule' AND conversation_id IS NULL AND schedule_id IS NULL
      AND completed_at IS NULL AND superseded_by IS NULL ORDER BY last_active_at DESC LIMIT 1`)
      .get(projectId) as { id: string; signature: string | null } | undefined
  }

  private insertAlert(roomId: string, input: ScheduleAlertInput, now: number) {
    this.db.prepare(`INSERT INTO messenger_alerts(id,room_id,schedule_id,schedule_date,title,body,created_at,summary_group,overdue_count,end_reminder)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(), roomId, input.scheduleId, input.date, input.title, input.body, now,
        input.summaryGroup ?? null, input.overdueCount ?? null, input.endReminder === undefined ? null : Number(input.endReminder))
  }

  addScheduleAlert(projectId: string, input: ScheduleAlertInput, now = Date.now()): string {
    return logOpSync('messenger', '시간 알림 기록', () => this.db.transaction(() => {
      const open = this.unused(projectId)
      const id = open?.id ?? randomUUID()
      if (!open) this.db.prepare(`INSERT INTO messenger_rooms(id,kind,project_id,title,created_at,last_active_at) VALUES(?,'schedule',?,?,?,?)`)
        .run(id, projectId, t('messenger:alertsRoom'), now, now)
      else this.db.prepare('UPDATE messenger_rooms SET last_active_at=? WHERE id=?').run(now, id)
      this.insertAlert(id, input, now)
      return id
    })())
  }

  start(projectId: string, input: ScheduleAlertInput, sourceId?: string, now = Date.now()): string {
    return logOpSync('messenger', '일정 회차 시작', () => this.db.transaction(() => {
      const { scheduleId, date, title } = input
      const existing = this.db.prepare('SELECT room_id AS id FROM schedule_progress WHERE schedule_id=? AND date=?')
        .get(scheduleId, date) as { id: string | null } | undefined
      if (existing?.id) {
        if (this.room(existing.id).autoDone) this.touch(existing.id, now)
        return existing.id
      }
      const source = sourceId ? this.room(sourceId) : undefined
      const reuse = source && source.projectId === projectId && source.kind !== 'chat' && !source.conversationId &&
        source.completedAt === null && !source.supersededBy && (!source.scheduleId || source.scheduleId === scheduleId && source.scheduleDate === date)
      const id = reuse ? source.id : randomUUID()
      if (reuse) this.assignRoom(id, scheduleId, date, title, now)
      else {
        this.db.prepare(`INSERT INTO messenger_rooms(id,kind,project_id,schedule_id,schedule_date,title,created_at,last_active_at)
          VALUES(?,'schedule',?,?,?,?,?,?)`).run(id, projectId, scheduleId, date, title, now, now)
        this.insertAlert(id, { ...input, summaryGroup: 'notes' }, now)
      }
      this.linkProgress(id, scheduleId, date)
      return id
    })())
  }

  private assignRoom(id: string, scheduleId: string, date: string, title: string, now: number) {
    this.db.prepare('UPDATE messenger_rooms SET title=?,schedule_id=?,schedule_date=?,summary_signature=NULL,last_active_at=? WHERE id=?')
      .run(title, scheduleId, date, now, id)
  }

  private linkProgress(id: string, scheduleId: string, date: string) {
    this.db.prepare(`INSERT INTO schedule_progress(schedule_id,date,room_id) VALUES(?,?,?)
      ON CONFLICT(schedule_id,date) DO UPDATE SET room_id=excluded.room_id`).run(scheduleId, date, id)
  }

  startInConversation(conversationId: string, scheduleId: string, date: string, title: string): void {
    logOpSync('messenger', '대화에 일정 연결', () => this.db.transaction(() => {
      const id = this.roomOfConversation(conversationId)
      const room = id && this.room(id)
      if (!room || room.kind === 'chat' || room.completedAt !== null || room.supersededBy) throw new Error(t('main:scheduleAlertOnly'))
      if (room.scheduleId && (room.scheduleId !== scheduleId || room.scheduleDate !== date)) throw new Error(t('main:scheduleRoomBusy'))
      const other = this.db.prepare('SELECT 1 FROM schedule_progress WHERE schedule_id=? AND date=? AND room_id<>?').get(scheduleId, date, id)
      if (other) throw new Error(t('main:scheduleOtherRoom'))
      this.assignRoom(room.id, scheduleId, date, title, Date.now())
      this.linkProgress(room.id, scheduleId, date)
    })())
  }

  /** scheduled: 설정한 시각의 안내라 내용이 그대로여도 보낸다. 아니면(앱 시작) 같은 날 같은 안내는 다시 보내지 않는다 */
  addSummary(projectId: string, title: string, inputs: ScheduleAlertInput[], signature: string, now: number, scheduled = false): string | undefined {
    return logOpSync('messenger', '일정 안내 방 기록', () => this.db.transaction(() => {
      const fingerprint = createHash('sha256').update(signature).digest('hex')
      const last = this.unused(projectId)
      const id = last?.id ?? randomUUID()
      if (last) {
        if (!scheduled && last.signature === fingerprint) {
          const summary = this.db.prepare('SELECT created_at AS at FROM messenger_alerts WHERE room_id=? AND summary_group IS NOT NULL LIMIT 1')
            .get(id) as { at: number } | undefined
          if (summary && localDay(summary.at) === localDay(now)) return undefined
        }
        this.db.prepare('DELETE FROM messenger_alerts WHERE room_id=? AND summary_group IS NOT NULL').run(id)
        this.db.prepare('UPDATE messenger_rooms SET title=?,summary_signature=?,last_active_at=? WHERE id=?').run(title, fingerprint, now, id)
      } else {
        this.db.prepare(`INSERT INTO messenger_rooms(id,kind,project_id,title,summary_signature,created_at,last_active_at) VALUES(?,'schedule',?,?,?,?,?)`)
          .run(id, projectId, title, fingerprint, now, now)
      }
      for (const input of inputs) this.insertAlert(id, input, now)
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
  complete(roomId: string, schedules: ScheduleRepository, now = Date.now()): MessengerRoom {
    return logOpSync('messenger', '방 완료', () => this.db.transaction(() => {
      const work = this.db.prepare('SELECT schedule_id AS id,date FROM schedule_progress WHERE room_id=?').get(roomId) as
        { id: string; date: string } | undefined
      if (work) schedules.mark(work.id, work.date, 'complete', now)
      else completeRoom(this.db, roomId, now)
      return this.room(roomId)
    })())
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
    const title = room.scheduleId ? room.title : last?.title ?? room.title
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
