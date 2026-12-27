import './helpers/i18n.ts'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { TEAM_LABELS } from '../src/renderer/src/teamLabels.ts'

test('단독 모드에서 자동 제외만 잠그고 팀으로 돌아오면 저장값을 표시한다', async t => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: {} } })
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (url.endsWith('/teamStrip.css')) return { format: 'module', source: '', shortCircuit: true }
      return nextLoad(url, context)
    },
    resolve(specifier, context, nextResolve) {
      const path = specifier.startsWith('@shared/')
        ? new URL(`../src/shared/${specifier.slice('@shared/'.length)}.ts`, import.meta.url).href
        : specifier
      return nextResolve(path, context)
    },
  })
  t.after(() => hooks.deregister())
  const { teamExclusionDisplay } = await import('../src/renderer/src/components/TeamStrip.tsx')
  const account = { teamExcluded: false }
  assert.deepEqual(teamExclusionDisplay(account.teamExcluded, '사용량 한도'), {
    checked: true, automatic: true, label: '자동(단독 모드: 사용량 한도)',
  })
  assert.deepEqual(teamExclusionDisplay(account.teamExcluded), {
    checked: false, automatic: false, label: undefined,
  })
  assert.deepEqual(teamExclusionDisplay(true, '사용량 한도'), {
    checked: true, automatic: false, label: '제외됨 (직접)',
  })
})

test('계정 카드와 대화 팝업에서 같은 제외 표시를 쓰고 설정 창에 대화 갱신을 전달한다', () => {
  const read = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
  const components = 'renderer/src/components/'
  for (const name of ['AccountsSettings', 'TeamStrip']) {
    const source = read(`${components}${name}.tsx`)
    assert.match(source, /checked=\{exclusion\.checked\} disabled=\{exclusion\.automatic \|\|/)
  }
  assert.match(read(`${components}ChatPanel.tsx`), /workerView \|\| !!mini\?\.room[\s\S]*?<TeamStrip combined=\{combinedTeam\}/)
  assert.match(read('renderer/src/App.tsx'), /room === 'chat' && conversation \? \{ conversationId: conversation\.id \}[\s\S]*?invoke\('window\.openSettings', target\)/)
  assert.match(read(`${components}SettingsWindow.tsx`), /invoke\('window\.settingsTeamTarget'\)[\s\S]*?teamTarget=\{teamTarget\}/)
  assert.match(read('main/ipc.ts'), /event\.t === 'refresh' \|\| event\.t === 'rekeyed'[\s\S]*?settingsWindow\.webContents\.send\(CHAT_EVENT, payload\)/)
})

test('팀과 단독 모드 모두 같은 대화별 계속 맡기기 스위치를 한 줄에 표시한다', () => {
  const source = readFileSync(new URL('../src/renderer/src/components/TeamStrip.tsx', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../src/renderer/src/components/teamStrip.css', import.meta.url), 'utf8')
  assert.match(source, /<label className=\{.switch team-keep.*mode\?\.stoppedByUsage/)
  assert.match(source, /role="switch" checked=\{mode\?\.keep \?\? false\}/)
  assert.match(source, /TEAM_LABELS.keepTeam\(mode\?\.teammateStopPercent\)/)
  assert.match(source, /title=\{TEAM_LABELS.keepTeamTitle\(mode\?\.teammateStopPercent\)\}/)
  assert.equal(TEAM_LABELS.keepTeam(87), '팀원 모두 87% 이상이면 팀 모드 계속')
  assert.equal(TEAM_LABELS.keepTeamTitle(87), '모든 팀원이 87% 이상이면 묻지 않고 팀 모드를 계속합니다. 기준 미만 팀원이 있으면 그 팀원에게만 원래 규칙으로 맡깁니다. 모두 돌아오면 자동으로 꺼집니다.')
  assert.match(css, /\.team-pop \.team-keep \{[^}]*white-space: nowrap;[^}]*min-width: max-content;/)
  assert.match(source, /invoke\('team.setKeep', conversationId, keep\)/)
  assert.doesNotMatch(source, /!mode\?\.solo && mode\?\.keep/)
})


test('늦게 끝난 사용량 조회는 메인에서 팀 모드를 다시 계산하고 모드 이벤트로 스위치를 갱신한다', () => {
  const read = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
  const ipc = read('main/ipc.ts')
  const strip = read('renderer/src/components/TeamStrip.tsx')
  assert.match(strip, /invoke\('accounts.usage', m.accountId, conversationId\)/)
  assert.match(ipc, /'accounts.usage': async \(id, conversationId, recheck\) => \{[\s\S]*?orchestra.usageForTeam\(conversationId, id\)/)
  assert.match(ipc, /onTeamModeChanged = \(conversationId, mode\) => registry.broadcast\(CHAT_EVENT, \{ conversationId, event: \{ t: 'teamModeChanged', mode \}/)
  assert.match(strip, /event.t === 'teamModeChanged'[\s\S]*?setMode\(\{ target: modeTarget, value: event.mode \}\)/)
})
