import './helpers/i18n'
import { t } from '../src/shared/i18n'
// 맡긴 일 진행 표시·CLI 돌아올 때 끄기·CLI에서 리드 바꾸기
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cardsByRequest, consumeWorkerEvent, progressReducer, STATUS_LABEL, type ProgressAction, type ProgressState } from '../src/renderer/src/progress'
import type { Message } from '../src/shared/ipc-types'

const run = (events: any[]): ProgressState => {
  let state: ProgressState = []
  for (const e of events) consumeWorkerEvent({ conversationId: 'c', taskId: 't1', taskTitle: '세기', accountName: 'acc', provider: 'codex', requestId: 'old', version: 0, event: e }, (a: ProgressAction) => { state = progressReducer(state, a) }, 1000)
  return state
}

test('맡긴 일 상태: 실행 중 → 단계 → 질문/완료/오류/취소', () => {
  let s = run([{ t: 'task', status: 'running' }, { t: 'tool', name: 'Glob', phase: 'start' }])
  assert.equal(s[0].status, 'running'); assert.equal(STATUS_LABEL[s[0].status], '실행 중'); assert.match(s[0].step, /Glob/); assert.match(s[0].who, /리드가 acc에게 맡겼습니다/)
  for (const [st, label] of [['question', '질문'], ['done', '완료'], ['error', '오류'], ['stopped', '중지됨']] as const) {
    s = run([{ t: 'task', status: 'running' }, { t: 'idle', status: st }])
    assert.equal(s[0].status, st); assert.equal(STATUS_LABEL[s[0].status], label)
  }
})

test('원래 요청이 목록에서 빠져도 카드는 다른 요청 아래로 이동하지 않는다', () => {
  const cards = run([{ t: 'task', status: 'running' }])
  const groups = cardsByRequest(cards, [{ id: 'new1', role: 'user' } as any, { id: 'a', role: 'lead' } as any])
  assert.equal(groups.get('new1'), undefined)
})

test('카드는 AI가 돌려준 사용자 메시지 공식 ID에 붙고, 다음 요청으로 옮겨 가지 않는다', () => {
  const message = (id: string, role: Message['role']): Message => ({ id, role, text: id, createdAt: 0, accountId: null, provider: 'codex', kind: null })
  const cards = run([{ t: 'task', status: 'running' }])
  const groups = cardsByRequest(cards, [message('old', 'user'), message('reply', 'lead'), message('next', 'user')])
  assert.equal(groups.get('old')?.length, 1)
  assert.equal(groups.has('next'), false)
})

test('CLI 화면: 닫기 배너·버튼 없음, 리드 바꾸기는 끄기 → switchLead → 다시 열기 순서', () => {
  const src = readFileSync(new URL('../src/renderer/src/components/ChatColumn.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /CLI를 닫아 주세요/); for (const [, key] of src.matchAll(/t\('(chat:\w+)'/g)) assert.doesNotMatch(t(key as 'chat:closeNow'), /CLI를 닫아 주세요/); assert.doesNotMatch(src, /cli-close/)
  assert.match(src, /t\('chat:closeAfterReply'\)/); assert.match(src, /t\('chat:closeNow'\)/);
  assert.equal(t('chat:closeAfterReply'), '답변 후 닫기'); assert.equal(t('chat:closeNow'), '지금 닫기'); assert.match(src, /<TeamStrip/)
  const body = src.slice(src.indexOf('const changeLead'), src.indexOf('const toggle'))
  const [a, b, c] = ['await close()', "api.invoke('chat.switchLead', conversation.id, next, 'default', accountId, true)", "open('resume', next, result)"].map(x => body.indexOf(x))
  assert.ok(a >= 0 && a < b && b < c)
  assert.match(body, /if \(!mounted\.current \|\| !result\) return/)
  assert.match(body, /finally \{ if \(mounted\.current\) setSwitching\(false\) \}/)
  assert.doesNotMatch(body, /Promise\.race|setTimeout/)
})

test('permission dialog reads only requested open files once per request instead of on typing', async () => {
  const { stripTypeScriptTypes } = await import('node:module')
  const src = readFileSync(new URL('../src/renderer/src/components/PermissionDialog.tsx', import.meta.url), 'utf8')
  const begin = src.indexOf('    let alive = true', src.indexOf("api.invoke('permission.current')"))
  const end = src.indexOf('  const answer', begin)
  const effect = src.slice(begin, end).split('  }, [')[0]
  assert.doesNotMatch(effect, /onDidChangeContent|onFsChanged|onDidCreateModel/)
  const code = stripTypeScriptTypes(`function run() { ${effect} }`)
  const reads: string[] = []
  let reported: any[] = []
  const models = ['target.ts', 'other.ts'].map(path => ({ uri: { scheme: 'file', path: '/p/tab/' + path }, getValue: () => 'edited' }))
  const api = { invoke: async (channel: string, ...args: any[]) => {
    if (channel === 'fs.read') { reads.push(args[1]); return { text: 'saved' } }
    if (channel === 'editor.files') reported = args[0]
  } }
  const run = new Function('request', 'monaco', 'api', 'setError', 'errText', `${code}; return run()`)
  run({ id: 'permission', tool: 'Edit', kind: 'file', raw: { input: { file_path: 'C:/project/target.ts' } }, detail: '' }, { editor: { getModels: () => models } }, api, () => {}, String)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(reads, ['target.ts'])
  assert.deepEqual(reported, [{ projectId: 'p', path: 'target.ts', dirty: true }])
  reads.length = 0
  run(null, { editor: { getModels: () => models } }, api, () => {}, String)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reads.length, 0)
})

test('selected tab permission uses its inline card without subscribing to the window queue', () => {
  const dialog = readFileSync(new URL('../src/renderer/src/components/PermissionDialog.tsx', import.meta.url), 'utf8')
  const app = readFileSync(new URL('../src/renderer/src/App.tsx', import.meta.url), 'utf8')
  assert.match(dialog, /const inlineCard = inline \|\| tabControlled/)
  assert.match(dialog, /useEffect\(\(\) => \{\s*if \(tabControlled\) return[\s\S]*?api\.onPermission/)
  assert.match(app, /tabPermissions\?\.conversationId === conversation\.id \? tabPermissions\.request : null/)
})

test('recent remove is keyboard reachable and transfers focus', () => {
  const css = readFileSync('src/renderer/src/styles.css', 'utf8')
  assert.doesNotMatch(css.match(/^button\.icon .*$/m)![0], /visibility/)
  assert.ok(css.includes('.project-row:focus-within button.icon'))
  const menu = readFileSync('src/renderer/src/components/MenuBar.tsx', 'utf8')
  assert.ok(menu.includes('nextElementSibling') && menu.includes('previousElementSibling'))
})
