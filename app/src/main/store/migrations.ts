// 스키마 버전별 변경. 새 변경은 배열 끝에 추가한다(기존 항목은 고치지 않는다).
export interface Migration {
  version: number
  name: string
  sql: string
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'initial schema',
    sql: `
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('claude','codex')),
  name TEXT NOT NULL,
  home TEXT NOT NULL
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_opened_at INTEGER NOT NULL
);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  lead_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_conversations_project ON conversations(project_id);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  role TEXT NOT NULL CHECK (role IN ('lead','worker')),
  provider_session_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_sessions_conversation ON sessions(conversation_id);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  worker_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','question','done','error','cancelled')),
  result TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX idx_tasks_conversation ON tasks(conversation_id);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','lead','worker','system')),
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_messages_conversation ON messages(conversation_id, created_at);

CREATE TABLE lead_changes (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  from_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  to_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_lead_changes_conversation ON lead_changes(conversation_id);
`
  },
  {
    version: 2,
    name: 'keep removed projects',
    sql: 'ALTER TABLE projects ADD COLUMN removed_at INTEGER;'
  },
  {
    version: 3,
    name: 'lead model and lead session',
    sql: `
ALTER TABLE conversations ADD COLUMN lead_model TEXT NOT NULL DEFAULT 'default';
ALTER TABLE conversations ADD COLUMN lead_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL;
ALTER TABLE sessions ADD COLUMN model TEXT NOT NULL DEFAULT 'default';
ALTER TABLE messages ADD COLUMN kind TEXT;
UPDATE conversations SET lead_session_id = (SELECT s.id FROM sessions s WHERE s.conversation_id = conversations.id
  AND s.account_id = conversations.lead_account_id AND s.role = 'lead' ORDER BY s.created_at DESC LIMIT 1);
`
  },
  {
    version: 4,
    name: 'accounts rules and session cleanup',
    sql: `
ALTER TABLE accounts ADD COLUMN worker_model TEXT NOT NULL DEFAULT 'default';
ALTER TABLE sessions ADD COLUMN cleaned_at INTEGER;
CREATE TABLE rules (id INTEGER PRIMARY KEY CHECK(id=1), text TEXT NOT NULL DEFAULT '', merge_choice TEXT, asked INTEGER NOT NULL DEFAULT 0);
INSERT INTO rules(id) VALUES(1);
CREATE TABLE rule_backups (id TEXT PRIMARY KEY, original TEXT NOT NULL, backup TEXT NOT NULL, created_at INTEGER NOT NULL);
`
  },
  {
    version: 5,
    name: 'worker task metadata only',
    sql: `
CREATE TABLE tasks_v5 (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 worker_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
 session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
 title TEXT NOT NULL, files TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('running','question','done','error','cancelled','stopped')),
 started_at INTEGER NOT NULL, ended_at INTEGER
);
INSERT INTO tasks_v5 SELECT id, conversation_id, worker_account_id, session_id, '', '[]', status, started_at, ended_at FROM tasks;
CREATE TEMP TABLE messages_backup AS SELECT * FROM messages;
DROP TABLE messages;
DROP TABLE tasks;
ALTER TABLE tasks_v5 RENAME TO tasks;
CREATE INDEX idx_tasks_conversation ON tasks(conversation_id);
CREATE TABLE messages (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 role TEXT NOT NULL CHECK(role IN ('user','lead','worker','system')),
 account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
 task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL, kind TEXT
);
INSERT INTO messages SELECT * FROM messages_backup;
DROP TABLE messages_backup;
CREATE INDEX idx_messages_conversation ON messages(conversation_id, created_at);
`
  },
  {
    version: 6,
    name: 'app settings',
    sql: `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`
  },
  {
    version: 7,
    name: 'message result files',
    sql: `ALTER TABLE messages ADD COLUMN files TEXT;`
  },
  { version: 8, name: 'conversation and worker effort', sql: `ALTER TABLE conversations ADD COLUMN effort TEXT NOT NULL DEFAULT 'default';
ALTER TABLE accounts ADD COLUMN worker_effort TEXT NOT NULL DEFAULT 'default';` },
  { version: 9, name: 'hidden basic workspace project', sql: `ALTER TABLE projects ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;` },
  { version: 10, name: 'message attachments', sql: `ALTER TABLE messages ADD COLUMN attachments TEXT;` },
  { version: 11, name: 'lead session transcripts', sql: `
CREATE TABLE lead_sessions (
 conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 seq INTEGER NOT NULL, account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
 provider TEXT NOT NULL CHECK(provider IN ('claude','codex')), session_id TEXT NOT NULL,
 session_path TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(conversation_id, seq)
);
INSERT INTO lead_sessions SELECT c.id, 1, a.id, a.provider, s.provider_session_id, NULL, s.created_at
 FROM conversations c JOIN accounts a ON a.id=c.lead_account_id JOIN sessions s ON s.id=c.lead_session_id;
DELETE FROM messages;
UPDATE lead_changes SET summary='';
` },
  { version: 12, name: 'official session references', sql: `
CREATE TABLE known_lead_sessions (
 conversation_id TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(conversation_id,seq),
 FOREIGN KEY(conversation_id,seq) REFERENCES lead_sessions(conversation_id,seq) ON DELETE CASCADE
);
INSERT INTO known_lead_sessions SELECT conversation_id,seq FROM lead_sessions WHERE session_path IS NOT NULL;
ALTER TABLE lead_sessions DROP COLUMN session_path;
` },
  { version: 13, name: 'original program model and effort settings', sql: `
ALTER TABLE conversations DROP COLUMN effort;
UPDATE conversations SET lead_model='default';
UPDATE sessions SET model='default' WHERE role='lead';
UPDATE settings SET value=json_remove(value,'$.model') WHERE key='lead.last' AND json_valid(value);
` },
  // 기본 계정의 자동 이름('… 기본 계정')만 'Claude'·'Codex'로 바꾼다. 같은 이름이 이미 있으면 그대로 둔다(사용자 지정 이름은 건드리지 않음)
  { version: 14, name: 'account default aliases', sql: `
UPDATE accounts SET name='Claude' WHERE provider='claude' AND name='Claude 기본 계정'
 AND NOT EXISTS (SELECT 1 FROM accounts o WHERE o.id<>accounts.id AND lower(trim(o.name))='claude');
UPDATE accounts SET name='Codex' WHERE provider='codex' AND name='Codex 기본 계정'
 AND NOT EXISTS (SELECT 1 FROM accounts o WHERE o.id<>accounts.id AND lower(trim(o.name))='codex');
` },
  // 리드 바꾸기에 요약 단계가 없어졌다: lead_changes는 세션 번호만 남긴다.
  // 직전 리드의 대화(바꿀 때 공식 기록에서 읽은 것) 하나만 화면용으로 저장한다. after_seq까지의 리드 세션은 이 사본으로 보인다
  { version: 15, name: 'lead switch without summary, stored previous lead conversation', sql: `
ALTER TABLE lead_changes DROP COLUMN summary;
ALTER TABLE lead_changes ADD COLUMN from_session_id TEXT;
ALTER TABLE lead_changes ADD COLUMN to_session_id TEXT;
CREATE TABLE lead_previous (
 conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
 after_seq INTEGER NOT NULL,
 provider TEXT NOT NULL CHECK(provider IN ('claude','codex')),
 session_id TEXT NOT NULL,
 messages TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
` },
  // 대화 목록은 공식 세션 목록에서 그때그때 만든다(PLAN 2장 세션 목록·/resume). 리드 세션 번호를 DB에 두지 않는다:
  // conversations·lead_sessions·known_lead_sessions·lead_changes·lead_previous·messages와 sessions의 리드 줄을 없앤다.
  // 대화 번호 = 리드 세션 id. 작업(tasks)·워커 세션(sessions)은 대화의 마지막 리드 세션 id로 다시 붙이고, 작업에는 프로젝트·리드 계정을 직접 둔다.
  // 리드 세션 id가 없는 작업도 워커 이어 쓰기를 위해 기존 소유 키를 유지한다.
  // openDb는 백업 뒤 기존 Claude 리드를 공식 tagSession으로 표시하고 옮긴다. pending_tags는 새 리드 표시 실패·오프라인 이전의 재시도만 남긴다.
  // 프로젝트별 마지막 대화(settings conversation.last.*)는 {id: 세션 id, accountId, provider}로 바꾼다.
  { version: 16, name: 'session list from official lists, no lead session ids', sql: `
CREATE TEMP TABLE conv_key AS
 SELECT c.id AS old, c.project_id AS project_id, c.lead_account_id AS account_id, a.provider AS provider,
  COALESCE((SELECT s.provider_session_id FROM sessions s WHERE s.id=c.lead_session_id AND s.role='lead'),
   (SELECT l.session_id FROM lead_sessions l WHERE l.conversation_id=c.id ORDER BY l.seq DESC LIMIT 1), c.id) AS new
 FROM conversations c LEFT JOIN accounts a ON a.id=c.lead_account_id;
CREATE TABLE attachment_roots (session_id TEXT NOT NULL, directory TEXT PRIMARY KEY);
INSERT INTO attachment_roots SELECT new, old FROM conv_key;
CREATE TABLE pending_tags (
 provider TEXT NOT NULL CHECK(provider IN ('claude','codex')), home TEXT NOT NULL, session_id TEXT NOT NULL, cwd TEXT NOT NULL,
 created_at INTEGER NOT NULL, PRIMARY KEY(provider, home, session_id)
);
INSERT OR IGNORE INTO pending_tags SELECT l.provider, a.home, l.session_id, p.path, l.created_at
 FROM lead_sessions l JOIN accounts a ON a.id=l.account_id JOIN conversations c ON c.id=l.conversation_id JOIN projects p ON p.id=c.project_id
 WHERE l.provider='claude';
INSERT OR IGNORE INTO pending_tags SELECT a.provider, a.home, s.provider_session_id, p.path, s.created_at
 FROM sessions s JOIN accounts a ON a.id=s.account_id JOIN conversations c ON c.id=s.conversation_id JOIN projects p ON p.id=c.project_id
 WHERE s.role='lead' AND a.provider='claude' AND s.provider_session_id<>'';
CREATE TABLE sessions_v16 (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL,
 account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
 role TEXT NOT NULL CHECK (role = 'worker'),
 provider_session_id TEXT NOT NULL, created_at INTEGER NOT NULL, model TEXT NOT NULL DEFAULT 'default', cleaned_at INTEGER
);
INSERT INTO sessions_v16 SELECT s.id, k.new, s.account_id, 'worker', s.provider_session_id, s.created_at, s.model, s.cleaned_at
 FROM sessions s JOIN conv_key k ON k.old=s.conversation_id WHERE s.role='worker';
CREATE TABLE tasks_v16 (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL,
 project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
 lead_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
 worker_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
 session_id TEXT REFERENCES sessions_v16(id) ON DELETE SET NULL,
 title TEXT NOT NULL, files TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('running','question','done','error','cancelled','stopped')),
 started_at INTEGER NOT NULL, ended_at INTEGER
);
INSERT INTO tasks_v16 SELECT t.id, k.new, k.project_id, k.account_id, t.worker_account_id,
 (SELECT v.id FROM sessions_v16 v WHERE v.id=t.session_id), t.title, t.files, t.status, t.started_at, t.ended_at
 FROM tasks t JOIN conv_key k ON k.old=t.conversation_id;
UPDATE settings SET value=(SELECT json_object('id', k.new, 'accountId', k.account_id, 'provider', k.provider) FROM conv_key k WHERE k.old=settings.value)
 WHERE key LIKE 'conversation.last.%' AND EXISTS (SELECT 1 FROM conv_key k WHERE k.old=settings.value);
DELETE FROM settings WHERE key LIKE 'conversation.last.%' AND NOT (json_valid(value) AND json_extract(value,'$.id') IS NOT NULL);
DROP TABLE messages;
DROP TABLE lead_changes;
DROP TABLE lead_previous;
DROP TABLE known_lead_sessions;
DROP TABLE lead_sessions;
DROP TABLE tasks;
DROP TABLE sessions;
DROP TABLE conversations;
ALTER TABLE sessions_v16 RENAME TO sessions;
ALTER TABLE tasks_v16 RENAME TO tasks;
CREATE INDEX idx_sessions_conversation ON sessions(conversation_id);
CREATE INDEX idx_tasks_conversation ON tasks(conversation_id);
DROP TABLE conv_key;
` },
  { version: 17, name: 'tasks status index', sql: `CREATE INDEX idx_tasks_status ON tasks(status);` },
  { version: 18, name: 'mcp endpoint keys', sql: `CREATE TABLE mcp_endpoints (key TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX idx_mcp_endpoints_conversation ON mcp_endpoints(conversation_id);` },
  { version: 19, name: 'team excluded accounts', sql: `ALTER TABLE accounts ADD COLUMN team_excluded INTEGER NOT NULL DEFAULT 0;` },
  { version: 20, name: '일정·회차·알림', sql: `
CREATE TABLE schedules (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, date TEXT NOT NULL, time TEXT,
 repeat TEXT NOT NULL CHECK(repeat IN ('once','daily','weekly','monthly')), weekdays TEXT NOT NULL,
 advance INTEGER, again INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE schedule_occurrence_states (
 schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE, date TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('complete','later','deleted')), PRIMARY KEY(schedule_id,date)
);
CREATE TABLE schedule_notices (
 key TEXT PRIMARY KEY, schedule_id TEXT REFERENCES schedules(id) ON DELETE CASCADE, date TEXT NOT NULL,
 payload TEXT, presented INTEGER NOT NULL DEFAULT 0
);
` },
  { version: 21, name: '즐겨찾기와 일정 연결', sql: `
CREATE TABLE favorites (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, form TEXT NOT NULL, content TEXT NOT NULL,
 skill INTEGER NOT NULL DEFAULT 0, conversation_id TEXT NOT NULL, created_at INTEGER NOT NULL, position INTEGER NOT NULL
);
ALTER TABLE schedules ADD COLUMN favorite_id TEXT REFERENCES favorites(id) ON DELETE SET NULL;
` },
  { version: 22, name: '업무 준비·마무리 챙김', sql: `
ALTER TABLE schedules ADD COLUMN advance_at_wrap_up INTEGER NOT NULL DEFAULT 0 CHECK(advance_at_wrap_up IN (0,1));
UPDATE settings SET value=json_remove(json_set(value, '$.prepareEnabled', value -> '$.morning'), '$.morning')
 WHERE key='schedule.settings' AND json_type(value, '$.morning') IN ('true','false');
DELETE FROM schedule_notices WHERE key LIKE 'morning:%';
` },
  { version: 23, name: '메신저 방·일정 알림', sql: `
CREATE TABLE messenger_rooms (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('chat','schedule')), project_id TEXT NOT NULL,
 conversation_id TEXT, schedule_id TEXT, title TEXT,
 created_at INTEGER NOT NULL, last_active_at INTEGER NOT NULL, completed_at INTEGER,
 auto_done INTEGER NOT NULL DEFAULT 0, reopened INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_messenger_rooms_project ON messenger_rooms(project_id);
CREATE INDEX idx_messenger_rooms_conversation ON messenger_rooms(conversation_id);
CREATE TABLE messenger_alerts (
 id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES messenger_rooms(id) ON DELETE CASCADE,
 schedule_id TEXT NOT NULL, schedule_date TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL,
 delivered INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_messenger_alerts_room ON messenger_alerts(room_id);
` },
  { version: 24, name: '메신저 방 안 읽음', sql: `
ALTER TABLE messenger_rooms ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;
` },
  { version: 25, name: '일정 상세·반복 규칙·기록', sql: `
ALTER TABLE schedules ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE schedules ADD COLUMN recurrence TEXT NOT NULL DEFAULT '{}';
ALTER TABLE schedules ADD COLUMN dropped_at TEXT;
ALTER TABLE schedules ADD COLUMN dropped_occurrence TEXT;
ALTER TABLE schedule_occurrence_states RENAME TO old_schedule_occurrence_states;
CREATE TABLE schedule_occurrence_states (
 schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE, date TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('complete','later','deleted','cancelled')), PRIMARY KEY(schedule_id,date)
);
INSERT INTO schedule_occurrence_states SELECT * FROM old_schedule_occurrence_states;
DROP TABLE old_schedule_occurrence_states;
` },
  { version: 26, name: '일정별 알림 설정', sql: `
ALTER TABLE schedules ADD COLUMN notifications INTEGER NOT NULL DEFAULT 1 CHECK(notifications IN (0,1));
` },
  { version: 27, name: '일정 시간 범위와 묶음 알림', sql: `
ALTER TABLE schedules ADD COLUMN end_time TEXT;
ALTER TABLE messenger_rooms ADD COLUMN summary_signature TEXT;
ALTER TABLE messenger_rooms ADD COLUMN superseded_by TEXT;
ALTER TABLE messenger_rooms ADD COLUMN schedule_date TEXT;
` },
  { version: 28, name: '일정 종료 날짜·시간 지정·알림 목록', sql: `
ALTER TABLE schedules ADD COLUMN end_date TEXT;
ALTER TABLE schedules ADD COLUMN timed INTEGER NOT NULL DEFAULT 0 CHECK(timed IN (0,1));
ALTER TABLE schedules ADD COLUMN reminders TEXT NOT NULL DEFAULT '[]';
ALTER TABLE messenger_alerts ADD COLUMN summary_group TEXT;
UPDATE schedules SET timed=1 WHERE time IS NOT NULL;
-- 기존 시간 없는 일정의 알림 시각(오전 9시에서 미리/다시 알림만큼 앞당긴 시각)을 보존한다.
UPDATE schedules SET reminders=(
 SELECT json_group_array(json_object('basis','start','daysBefore',(offset+899)/1440,
   'time',printf('%02d:%02d',((540-offset%1440+1440)%1440)/60,(540-offset%1440+1440)%60)))
 FROM (SELECT schedules.advance AS offset UNION SELECT schedules.again) WHERE offset IS NOT NULL
) WHERE timed=0 AND date<>'';
-- 이미 전달했거나 대기 중인 예전 알림도 새 기준의 키로 옮겨 다시 울리지 않게 한다.
WITH old_alerts AS MATERIALIZED (
 SELECT n.key AS old_key,n.schedule_id,n.date,
   CASE WHEN n.key='advance:'||n.schedule_id||':'||n.date THEN s.advance ELSE s.again END AS offset
 FROM schedule_notices n JOIN schedules s ON s.id=n.schedule_id
 WHERE s.timed=0 AND (n.key='advance:'||n.schedule_id||':'||n.date OR n.key='again:'||n.schedule_id||':'||n.date)
), new_keys AS MATERIALIZED (
 SELECT old_key,'reminder:'||schedule_id||':'||date||':start:'||((offset+899)/1440)||':'||
   printf('%02d:%02d',((540-offset%1440+1440)%1440)/60,(540-offset%1440+1440)%60) AS new_key
 FROM old_alerts WHERE offset IS NOT NULL
)
UPDATE schedule_notices SET key=(SELECT new_key FROM new_keys WHERE old_key=schedule_notices.key),
 payload=CASE WHEN payload IS NOT NULL AND json_valid(payload)
   THEN json_set(payload,'$.key',(SELECT new_key FROM new_keys WHERE old_key=schedule_notices.key)) ELSE payload END
 WHERE key IN (SELECT old_key FROM new_keys);
UPDATE schedules SET advance=NULL, again=NULL WHERE timed=0;
ALTER TABLE schedules DROP COLUMN favorite_id;
UPDATE schedule_notices SET payload=json_set(payload,'$.items',json((
 SELECT json_group_array(json_remove(value,'$.favoriteId')) FROM json_each(payload,'$.items')
))) WHERE payload IS NOT NULL AND json_valid(payload) AND json_type(payload,'$.items')='array';
` },
  { version: 29, name: '일정 시간 지정 열 제거', sql: `
ALTER TABLE schedules DROP COLUMN timed;
` },
  { version: 30, name: '일정 시간 알림 목록 통합', sql: `
-- 기존 다시 알림은 시작 전 한 번 울리는 분 값이므로 기존 시각을 그대로 보존한다.
UPDATE schedules SET reminders=(
 SELECT json_group_array(json_object('kind','before','minutes',offset))
 FROM (SELECT schedules.advance AS offset UNION SELECT schedules.again UNION SELECT 0) WHERE offset IS NOT NULL
) WHERE time IS NOT NULL;
-- 기존 전달 기록과 대기 알림의 키를 옮겨 같은 시각에 다시 울리지 않게 한다.
WITH old_notices AS MATERIALIZED (
 SELECT n.key AS old_key,n.schedule_id,n.date,
 CASE WHEN n.key='advance:'||n.schedule_id||':'||n.date THEN s.advance
      WHEN n.key='again:'||n.schedule_id||':'||n.date THEN s.again
      WHEN n.key='start:'||n.schedule_id||':'||n.date THEN 0 END AS offset
 FROM schedule_notices n JOIN schedules s ON s.id=n.schedule_id WHERE s.time IS NOT NULL
), new_keys AS MATERIALIZED (
 SELECT old_key,offset,'reminder:'||schedule_id||':'||date||':before:'||offset AS new_key
 FROM old_notices WHERE offset IS NOT NULL
)
UPDATE schedule_notices SET key=(SELECT new_key FROM new_keys WHERE old_key=schedule_notices.key),
 payload=CASE WHEN payload IS NOT NULL AND json_valid(payload) THEN json_set(payload,
 '$.key',(SELECT new_key FROM new_keys WHERE old_key=schedule_notices.key), '$.kind','reminder',
 '$.reminder',json_object('kind','before','minutes',(SELECT offset FROM new_keys WHERE old_key=schedule_notices.key))) ELSE payload END
 WHERE key IN (SELECT old_key FROM new_keys);
UPDATE schedule_notices SET payload=json_set(payload,'$.items',json((
 SELECT json_group_array(json_remove(json_set(value,'$.reminders',json(COALESCE(
  (SELECT reminders FROM schedules WHERE id=json_extract(value,'$.id')), '[]'))),'$.advance','$.again')) FROM json_each(payload,'$.items')
))) WHERE payload IS NOT NULL AND json_valid(payload) AND json_type(payload,'$.items')='array';
ALTER TABLE schedules DROP COLUMN advance;
ALTER TABLE schedules DROP COLUMN again;
` },
  { version: 31, name: '일정 회차 진행과 작업방', sql: `
CREATE TABLE schedule_progress (
 schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE, date TEXT NOT NULL,
 room_id TEXT UNIQUE REFERENCES messenger_rooms(id) ON DELETE SET NULL,
 PRIMARY KEY(schedule_id,date)
);
ALTER TABLE messenger_alerts ADD COLUMN overdue_count INTEGER;
ALTER TABLE messenger_alerts ADD COLUMN end_reminder INTEGER;
UPDATE messenger_rooms SET schedule_date=(
 SELECT a.schedule_date FROM messenger_alerts a WHERE a.room_id=messenger_rooms.id AND a.schedule_id=messenger_rooms.schedule_id
 GROUP BY a.room_id HAVING COUNT(DISTINCT a.schedule_date)=1
) WHERE schedule_id IS NOT NULL AND schedule_date IS NULL;
INSERT OR IGNORE INTO schedule_progress(schedule_id,date,room_id)
 SELECT r.schedule_id,r.schedule_date,r.id FROM messenger_rooms r
 JOIN schedules s ON s.id=r.schedule_id AND s.dropped_at IS NULL
 LEFT JOIN schedule_occurrence_states st ON st.schedule_id=r.schedule_id AND st.date=r.schedule_date
 WHERE r.schedule_date IS NOT NULL AND (r.completed_at IS NULL OR r.auto_done=1)
 AND (r.conversation_id IS NOT NULL OR EXISTS(SELECT 1 FROM messenger_alerts a WHERE a.room_id=r.id AND a.summary_group='notes'))
 AND (st.state IS NULL OR st.state='later') AND (s.repeat<>'once' OR s.date=r.schedule_date)
 ORDER BY r.last_active_at DESC;
` },
]
