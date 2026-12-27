import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { OpenOptions, Session } from '../src/main/adapters/types'
import { fixture, waitFor } from './fakes'
import { chatPermissionModes, unsupportedChatModes } from '../src/main/accounts/permissions'
import { chatPermissionOptions } from '../src/renderer/src/chatPermissions'

test('chat permission modes are the official values, and refused modes are hidden only by the CLI code', () => {
  assert.deepEqual([...chatPermissionModes.claude], ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk'])
  assert.deepEqual([...chatPermissionModes.codex], ['', 'untrusted', 'on-request', 'never'])
  assert.deepEqual(unsupportedChatModes('bypassPermissions', 'set_permission_mode: bypass_disabled'), ['bypassPermissions'])
  assert.deepEqual(unsupportedChatModes('plan', 'auto_mode_unavailable'), ['auto'])
  assert.deepEqual(unsupportedChatModes('dontAsk', 'invalid_mode'), ['dontAsk'])
  // 모르는 실패 문구는 아무 모드도 숨기지 않는다(추측하지 않음)
  assert.deepEqual(unsupportedChatModes('plan', 'connection reset'), [])
})

test('ChatPermissionPicker lists only the modes the session reports, with the labels from the picker', () => {
  assert.deepEqual(chatPermissionOptions(undefined), [])
  assert.deepEqual(chatPermissionOptions({ mode: 'plan', modes: [] }), [])
  assert.deepEqual(chatPermissionOptions({ mode: 'plan', modes: ['plan', 'default'] }), [
    { value: 'plan', label: 'Plan mode · 계획만' },
    { value: 'default', label: '기본 · 필요한 작업 확인' },
  ])
  assert.deepEqual(chatPermissionOptions({ mode: '', modes: ['', 'never'] }), [
    { value: '', label: 'Codex 기본값' },
    { value: 'never', label: '확인 없이 실행' },
  ])
})

test('lead base instructions leave account choice to teammate rules and use Han-ul tools', async () => {
  const { BASE_INSTRUCTIONS } = await import('../src/main/conversation/instructions')
  assert.doesNotMatch(BASE_INSTRUCTIONS, /most headroom/)
  assert.match(BASE_INSTRUCTIONS, /Follow the teammate rules when delegating/)
  assert.match(BASE_INSTRUCTIONS, /other orchestration commands, follow their intent with Han-ul tools/)
  assert.doesNotMatch(BASE_INSTRUCTIONS, /cco/)
  assert.match(BASE_INSTRUCTIONS, /global rules follow these base instructions and take precedence/)
})

// 대화 권한 선택 = 원래 설정 파일(Claude settings.json defaultMode, Codex config.toml approval_policy)과 동기화.
// 실제 ~/.claude·~/.codex를 건드리지 않도록 홈을 임시 폴더로 바꾼다.

const modes = { claude: ['default', 'acceptEdits', 'plan'], codex: ['', 'untrusted', 'on-request', 'never'] }
const fileOf = (home: string, provider: 'claude' | 'codex') => path.join(home, `.${provider}`, provider === 'claude' ? 'settings.json' : 'config.toml')
const writeMode = (file: string, provider: 'claude' | 'codex', mode: string) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, provider === 'claude' ? JSON.stringify({ permissions: { defaultMode: mode } }) : `approval_policy = "${mode}"\n`)
}

for (const provider of ['claude', 'codex'] as const) test(`${provider}: picker writes the original file and applies to lead, other leads and workers; new and external values follow the file`, async () => {
  const f = fixture()
  const saved = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME }
  const home = path.join(f.dir, 'home')
  process.env.USERPROFILE = home; process.env.HOME = home
  try {
    assert.equal(homedir(), home)
    const file = fileOf(home, provider)
    writeMode(file, provider, provider === 'claude' ? 'default' : 'untrusted')
    const start = provider === 'claude' ? 'default' : 'untrusted', next = provider === 'claude' ? 'acceptEdits' : 'never'
    const calls: { role: string; mode: string }[] = []
    const opened: { role: string; state: { mode: string } }[] = []
    for (const adapter of Object.values(f.adapters)) adapter.readUsage = async () => ({ windows: [{ label: 'primary', percent: 30 }], checkedAt: Date.now() })
    const adapter = f.adapters[provider], open = adapter.open.bind(adapter)
    adapter.open = async (opts: OpenOptions) => {
      // 실제 CLI처럼 시작 값은 원래 설정 파일에서 읽는다
      const text = readFileSync(file, 'utf8')
      const state = { mode: provider === 'claude' ? JSON.parse(text).permissions.defaultMode : text.match(/approval_policy = "([^"]*)"/)![1] }
      const role = opts.role ?? 'lead'
      opened.push({ role, state })
      return Object.assign(await open(opts), {
        async readPermissionMode() { return { mode: state.mode, modes: modes[provider] } },
        async setPermissionMode(mode: string) { calls.push({ role, mode }); state.mode = mode; return { mode, modes: modes[provider] } }
      }) as Session
    }
    const service = f.createService()
    const a = service.create(f.project.id, 'a', provider).id
    const b = service.create(f.project.id, 'b', provider).id
    assert.equal((await service.readPermissionMode(a))?.mode, start)
    assert.equal((await service.readPermissionMode(b))?.mode, start)
    service.orchestra.dispatch(a, [{ title: '기록', prompt: 'Write ok.', files: ['note.txt'], worker: provider }])
    await waitFor(() => adapter.sessions.some(s => s.sent.some(t => t.includes('기록'))))
    const worker = opened.find(o => o.role === 'worker')!
    assert.equal(worker.state.mode, start, '새 워커는 파일 값으로 시작')

    calls.length = 0
    assert.equal((await service.setPermissionMode(a, next)).mode, next)
    const text = readFileSync(file, 'utf8')
    if (provider === 'claude') assert.equal(JSON.parse(text).permissions.defaultMode, next)
    else assert.match(text, /approval_policy = "never"/)
    // 리드 a, 같은 계정의 다른 리드 b, 실행 중 워커에 공식 명령(Claude set_permission_mode / Codex 다음 turn/start approvalPolicy)
    assert.deepEqual(calls.map(c => c.role).sort(), ['lead', 'lead', 'worker'])
    assert.ok(calls.every(c => c.mode === next))
    assert.equal((await service.readPermissionMode(b))?.mode, next)

    // 밖(CLI /config·설정 화면·편집기)에서 파일이 바뀌면 다음 읽기에 반영되고 세션도 맞춘다
    calls.length = 0
    writeMode(file, provider, start)
    assert.equal((await service.readPermissionMode(a))?.mode, start)
    assert.deepEqual(calls, [{ role: 'lead', mode: start }])
    // 새 대화도 파일 값으로 시작
    const c = service.create(f.project.id, 'c', provider).id
    assert.equal((await service.readPermissionMode(c))?.mode, start)
    assert.equal(opened.at(-1)!.state.mode, start)
  } finally {
    process.env.USERPROFILE = saved.USERPROFILE; process.env.HOME = saved.HOME
    await f.cleanup()
  }
})
