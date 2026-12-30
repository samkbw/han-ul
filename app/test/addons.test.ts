import './helpers/i18n'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { spawn } from 'node:child_process'
import { AddonMcp } from '../src/main/addons/mcp'
import { AddonRepository } from '../src/main/addons/repository'
import { AddonScripts } from '../src/main/addons/scripts'
import type { SpawnCli } from '../src/main/adapters/process'
import { leadTools, workerTools } from '../src/main/bridge'
import { addonAsks, addonPath, checkAddonDraft } from '../src/shared/addons'

const page = { name: '계산기', kind: 'page', entry: 'index.html', files: [{ path: 'index.html', content: '<h1>계산기</h1>' }, { path: 'lib/a.js', content: '1' }] }
const mine = (id: string) => id === 'c'
function home(t: TestContext): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-addons-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
function saved(repo: AddonRepository, input: unknown): string {
  return repo.decide(repo.propose('c', input), mine, true)!
}

test('폴더 밖 경로와 Windows에서 다른 뜻이 되는 이름을 거절한다', () => {
  assert.equal(addonPath('lib\\a.js'), 'lib/a.js')
  for (const bad of ['', '../a', 'a/../b', '/a', 'C:/a', 'a:b', 'a//b', 'con', 'nul.txt', 'a.', 'a ', 'addon.json', 'ADDON.JSON', 'a\0b']) assert.throws(() => addonPath(bad), bad)
})

test('종류별로 필요한 값과 파일을 확인한다', () => {
  assert.equal(checkAddonDraft(page).manifest.entry, 'index.html')
  for (const bad of [
    { ...page, entry: 'none.html' }, { ...page, kind: 'other' }, { ...page, name: ' ' }, { ...page, entry: 'lib/a.js' },
    { ...page, uses: { scripts: ['run.js'] } }, { ...page, uses: { web: ['http://example.com'] } }, { ...page, uses: { mcp: [{ server: 'a' }] } },
    { ...page, files: [...page.files, { path: 'INDEX.html', content: '' }] },
    { name: 'x', kind: 'link', content: 'file:///C:/a' }, { name: 'x', kind: 'file', content: '../a' }, { name: 'x', kind: 'prompt', content: '$s', skill: true }
  ]) assert.throws(() => checkAddonDraft(bad))
  assert.deepEqual(checkAddonDraft({ ...page, uses: { web: ['https://example.com/path'] } }).manifest.uses.web, ['https://example.com'])
  assert.equal(addonAsks(checkAddonDraft(page).manifest), false)
})

test('초안은 다시 켜도 남고, 확인해야 저장되며 다른 대화에서는 보이지 않는다', t => {
  const dir = home(t)
  const id = new AddonRepository(dir).propose('c', page)
  const repo = new AddonRepository(dir)
  assert.deepEqual(repo.list().items, [])
  assert.deepEqual(repo.proposals(mine).map(item => item.id), [id])
  assert.deepEqual(repo.proposals(() => false), [])
  assert.throws(() => repo.decide(id, () => false, true))
  repo.decide(id, mine, true)
  assert.deepEqual(repo.proposals(mine), [])
  assert.equal(repo.list().items[0].name, '계산기')
})

test('저장 확인은 초안을 하나씩 넘기고 저장 후 마지막 번호를 줄이며 초안별 편집값을 유지한다', t => {
  const ui = readFileSync(path.join('src/renderer/src/addons/AddonConfirmations.tsx'), 'utf8')
  assert.match(ui, /items\.length > 1 &&/)
  assert.match(ui, /setPosition\(index - 1\)/)
  assert.match(ui, /setPosition\(index \+ 1\)/)
  assert.match(ui, /Math\.min\(position, Math\.max\(0, items\.length - 1\)\)/)
  assert.match(ui, /changes\[original\.id\]/)
  assert.match(ui, /<dd>{item\.name}<\/dd>/)
  assert.match(ui, /editing && <Fields[\s\S]*\[item\.id\]: \{ \.\.\.editing, \.\.\.patch }/)
  assert.match(ui, /'addons.decide', conversationId, item.id, save, editing && item/)

  const repo = new AddonRepository(home(t))
  repo.propose('c', page)
  repo.propose('c', { ...page, name: '달력' })
  const [first, last] = repo.proposals(mine)
  const edited = { ...first, description: '고친 설명', usage: '사용 방법' }
  repo.decide(last.id, mine, true)
  assert.deepEqual(repo.proposals(mine).map(item => item.id), [first.id])
  const savedId = repo.decide(first.id, mine, true, edited)!
  assert.equal(repo.get(savedId).description, edited.description)
})

test('고치면 준 파일만 바뀌고 허용은 다시 받아야 한다', t => {
  const repo = new AddonRepository(home(t))
  const id = saved(repo, { ...page, uses: { sendToAI: true } })
  assert.equal(repo.get(id).needsApproval, true)
  repo.approve(id, repo.get(id).revision)
  assert.equal(repo.get(id).needsApproval, false)
  repo.rename(id, '새 이름')
  assert.equal(repo.get(id).needsApproval, false, '이름만 바꾸면 그대로')
  assert.equal(saved(repo, { ...page, id, uses: { sendToAI: true }, files: [{ path: 'lib/a.js', content: '2' }] }), id)
  assert.deepEqual(repo.read(id).files.map(file => file.content), ['<h1>계산기</h1>', '2'])
  assert.equal(repo.get(id).needsApproval, true)
})

test('내보낸 파일을 가져오면 새 애드온이 되고 허용은 따라오지 않는다', t => {
  const dir = home(t), repo = new AddonRepository(dir), file = path.join(dir, 'x.hanul-addon')
  const id = saved(repo, page)
  repo.storageSet(id, '__proto__', { n: 1 })
  repo.exportTo(id, file)
  const copy = repo.importFrom(file)
  assert.notEqual(copy, id)
  assert.deepEqual(repo.read(copy).files, repo.read(id).files)
  assert.equal(repo.get(id).needsApproval, false)
  assert.equal(repo.get(copy).needsApproval, true)
  assert.deepEqual(repo.storageGet(id, '__proto__'), { n: 1 })
  assert.equal(repo.storageGet(copy, '__proto__'), null)
  const bad = JSON.parse(readFileSync(file, 'utf8'))
  bad.files.push({ path: '../../evil.txt', data: '' })
  writeFileSync(file, JSON.stringify(bad))
  assert.throws(() => repo.importFrom(file))
  assert.equal(existsSync(path.join(dir, 'evil.txt')), false)
  repo.remove(id)
  assert.deepEqual(repo.list().items.map(item => item.id), [copy])
})

test('읽을 수 없는 애드온이 있어도 나머지는 보인다', t => {
  const dir = home(t), repo = new AddonRepository(dir)
  const broken = saved(repo, page), ok = saved(repo, page)
  writeFileSync(path.join(dir, 'addons', broken, 'addon.json'), '{')
  assert.deepEqual(repo.list().items.map(item => item.id), [ok])
  assert.deepEqual(repo.list().broken.map(item => item.id), [broken])
})

test('허용한 뒤 디스크 내용이 바뀌거나 기록 없는 폴더면 다시 묻는다', t => {
  const dir = home(t), repo = new AddonRepository(dir), id = saved(repo, page)
  assert.equal(repo.approved(id).files.get('index.html')!.toString(), '<h1>계산기</h1>')
  const script = saved(repo, { name: 's', kind: 'script', entry: 'a.js', files: [{ path: 'a.js', content: '1' }] })
  assert.throws(() => repo.approved(script))
  repo.approve(script, repo.get(script).revision)
  repo.approved(script)
  writeFileSync(path.join(dir, 'addons', script, 'a.js'), '2')
  assert.throws(() => repo.approved(script))
  rmSync(path.join(dir, 'addon-data', 'state.json'))
  assert.equal(new AddonRepository(dir).get(id).needsApproval, true)
  assert.equal(addonAsks(checkAddonDraft({ name: 'f', kind: 'file', content: 'C:\\a.exe' }).manifest), true)
})

test('대화 번호가 바뀌면 초안도 따라간다', t => {
  const dir = home(t), repo = new AddonRepository(dir), draft = repo.propose('임시', page)
  repo.rekey('임시', 'c')
  assert.deepEqual(new AddonRepository(dir).proposals(mine).map(item => item.id), [draft])
})

test('기존 즐겨찾기는 항목마다 한 번만 옮긴다', t => {
  const dir = home(t)
  const rows = [
    { id: '1', title: '방법', form: 'method', content: '요약해 줘', skill: false }, { id: '2', title: '스킬', form: 'method', content: 'summary', skill: true },
    { id: '3', title: '링크', form: 'link', content: 'https://example.com', skill: false }, { id: '4', title: '앱', form: 'app', content: '계산기 화면', skill: false }
  ]
  new AddonRepository(dir).moveFavorites([...rows, { id: '5', title: '깨짐', form: 'link', content: 'x', skill: false }])
  const repo = new AddonRepository(dir)
  assert.equal(repo.list().items.length, 4)
  repo.moveFavorites([...rows, { id: '5', title: '고침', form: 'method', content: 'x', skill: false }])
  assert.deepEqual(repo.list().items.map(item => [item.name, item.kind, item.skill === true]),
    [['방법', 'prompt', false], ['스킬', 'prompt', true], ['링크', 'link', false], ['앱', 'prompt', false], ['고침', 'prompt', false]])
})

const direct: SpawnCli = (bin, args, _acc, cwd, env) => spawn(bin, args, { cwd, env: { ...process.env, ...env }, windowsHide: true })
const NODE = "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log('받음 '+JSON.parse(s).글);process.exitCode=3})"

test('스크립트에 입력을 주고 결과·종료 코드를 한글 그대로 받는다', async t => {
  const repo = new AddonRepository(home(t))
  const id = saved(repo, { name: 's', kind: 'script', entry: 'run.js', files: [
    { path: 'run.js', content: NODE },
    { path: 'run.ps1', content: "$data = $input | Out-String | ConvertFrom-Json\n[Console]::WriteLine('받음 ' + $data.글)\nexit 4" }
  ] })
  const missing = new AddonScripts(() => spawn(path.join(repo.dir(id), 'missing.exe'), [], { windowsHide: true }))
  let started = false
  await assert.rejects(missing.run(id, repo.dir(id), 'run.js', null, () => { started = true }))
  assert.equal(started, false)
  const scripts = new AddonScripts(direct)
  const js = await scripts.run(id, repo.dir(id), 'run.js', { 글: '안녕' })
  assert.deepEqual([js.output.trim(), js.exitCode, js.stopped], ['받음 안녕', 3, false])
  if (process.platform === 'win32') {
    const ps = await scripts.run(id, repo.dir(id), 'run.ps1', { 글: '안녕' })
    assert.deepEqual([ps.output.trim(), ps.exitCode], ['받음 안녕', 4], ps.error)
  }
})

test('실행 중인 스크립트를 멈춘다', async t => {
  const repo = new AddonRepository(home(t))
  const id = saved(repo, { name: 's', kind: 'script', entry: 'run.js', files: [{ path: 'run.js', content: 'setInterval(()=>{},1000)' }] })
  const scripts = new AddonScripts(direct)
  const running = scripts.run(id, repo.dir(id), 'run.js', null)
  await scripts.stop(id)
  assert.equal((await running).stopped, true)
})

test('MCP는 임시 스레드 하나를 이어서 쓰고 끊기면 새로 연다', async () => {
  const calls: string[] = []
  let failed: (message: string) => void = () => undefined
  const codex = { connectMcp: async (_acc: unknown, _cwd: string, options?: { failed?: (message: string) => void }) => {
    failed = options!.failed!
    return { call: async (method: string, params: any) => { calls.push(method); return method === 'thread/start' ? { thread: { id: 't', ephemeral: params.ephemeral } } : params }, close: async () => undefined }
  } }
  const mcp = new AddonMcp(codex as never, async () => ({ id: 'a' }) as never, () => 'C:/w')
  assert.deepEqual(await mcp.call('s', 'x', { n: 1 }), { threadId: 't', server: 's', tool: 'x', arguments: { n: 1 } })
  await mcp.call('s', 'x', undefined)
  assert.deepEqual(calls, ['thread/start', 'mcpServer/tool/call', 'mcpServer/tool/call'])
  failed('끊김')
  await mcp.call('s', 'x', undefined)
  assert.equal(calls.filter(method => method === 'thread/start').length, 2)
  await assert.rejects(new AddonMcp(codex as never, async () => undefined, () => '').call('s', 'x', null))
})

test('리드와 팀원이 같은 애드온 도구를 쓴다', () => {
  for (const name of ['list_addons', 'read_addon', 'run_addon', 'create_addon', 'test_addon', 'read_addon_history']) {
    assert.equal(leadTools.some(tool => tool.name === name), true)
    assert.equal(workerTools.some(tool => tool.name === name), true)
  }
  assert.equal(leadTools.some(tool => tool.name.endsWith('_favorite') || tool.name === 'list_favorites'), false)
})

import { validateProposal, initialRequest, answerHistory } from '../src/main/addons/history'
import type { Message } from '../src/shared/ipc-types'
import { addonTitle, composeAddon, splitAddon } from '../src/shared/addonMessage'

test('카드 값 검사와 옛 형식, 순서와 허용 유지', t => {
  for (const card of [{ columns: 5, css: '' }, { columns: 2, css: 2 }, { columns: 1, css: '.card{app-region:drag}' }, {columns:1,height:241,css:'' }])
    assert.throws(() => checkAddonDraft({ ...page, card }))
  const dir = home(t), repo = new AddonRepository(dir)
  const a = saved(repo, page), b = saved(repo, page)
  const old = repo.get(a)
  assert.equal(old.usage, undefined)
  repo.update(a, { ...old, card: { columns: 1, css: '.name{display:none}' } })
  assert.equal(repo.get(a).revision, old.revision)
  repo.order([b,a])
  assert.deepEqual(new AddonRepository(dir).list().items.map(x => x.id), [b,a])
})

test('필수 항목, 요청 인용과 내보내기, 답변 범위', t => {
  const input = { ...page, description: 'd', usage: 'u' }
  for (const key of ['name','description','usage']) assert.throws(() => validateProposal({ ...input, [key]: ' ' }))
  const messages = [{ role:'user', text:'secret' }, { role:'lead', id:'a', text:'answer' }, { role:'user', text:'later' }] as Message[]
  assert.throws(() => initialRequest([], 'secret'))
  assert.throws(() => initialRequest(messages, 'answer'))
  assert.throws(() => answerHistory([], 'a'))
  assert.equal(answerHistory(messages,'a').items.length, 2)
  const dir = home(t), repo = new AddonRepository(dir)
  const id = repo.decide(repo.propose('c', input, initialRequest(messages, 'secret')), mine, true)!
  assert.equal(repo.get(id).request, 'secret')
  const file = path.join(dir,'export')
  repo.exportTo(id,file)
  assert.ok(!readFileSync(file,'utf8').includes('secret'))
})

test('초안 시험은 파일별로 기록하고 내용이 달라지면 무효', t => {
  const dir = home(t), repo = new AddonRepository(dir)
  const id = repo.propose('c', { ...page, uses: { scripts: ['lib/a.js'] } })
  assert.throws(() => repo.trial(id,mine), /lib\/a.js/)
  assert.throws(() => repo.trial(id,mine,'b.js'), /lib\/a.js/)
  assert.throws(() => repo.trial(id,() => false,'lib/a.js'))
  const trial = repo.trial(id,mine,'lib/a.js')
  const temp = trial.prepare()
  try { assert.equal(readFileSync(path.join(temp.dir,trial.script),'utf8'),'1') } finally { temp.clean() }
  trial.record(true)
  assert.equal(repo.proposals(mine)[0].tests?.['lib/a.js'],true)
  const file = path.join(dir,'addon-data','drafts',id+'.json')
  const draft = JSON.parse(readFileSync(file,'utf8'))
  draft.files[1].content = '2'
  writeFileSync(file,JSON.stringify(draft))
  assert.equal(repo.proposals(mine)[0].tests,undefined)
  assert.throws(() => trial.record(true))
})

test('추가 표시 전송과 취소', () => {
  assert.match(composeAddon('body','a'),/answerId=a/)
  assert.ok(composeAddon('body','').startsWith('body'))
  assert.equal(composeAddon('body',null),'body')
})

import { Addons, type AddonDeps } from '../src/main/addons'

test('도구가 대화를 제한하고 초안 시험마다 허용을 받는다', async t => {
  const repo = new AddonRepository(home(t))
  const shown: string[][] = []
  const addons = new Addons({
    repository: repo, resolveConversation: (id: string) => id, changed: () => {},
    messages: (id: string) => id === 'c' ? [{ role:'user', text:'request' }, { role:'lead', id:'result', text:'done' }] as Message[] : [],
    confirmRun: async (options: { details?: string[] }) => { shown.push(options.details!); return 'once' }
  } as unknown as AddonDeps)
  const input = { name:'echo', description:'echo input', usage:'echo', request:'request', kind:'script', entry:'echo.js',
    files: [{ path:'echo.js', content:'process.stdin.pipe(process.stdout)' }] }
  await assert.rejects(() => addons.tools.create_addon('other',input))
  await assert.rejects(() => addons.tools.read_addon_history('other',{ answerId:'result' }))
  const { id } = await addons.tools.create_addon('c',input)
  for (const n of [1,2]) {
    const result = await addons.tools.test_addon('c',{ id, input:{ n } })
    assert.deepEqual(JSON.parse(result.output),{ n })
  }
  assert.deepEqual(shown.map(lines => lines[0]),['echo.js','echo.js'])
  const saved = repo.decide(id,mine,true)!
  assert.equal(repo.get(saved).needsApproval,true)
})

test('꾸미기와 주의 유지·지우기, 내보내기 이름 충돌', t => {
  const dir = home(t), repo = new AddonRepository(dir)
  const card = { columns: 4, height: 240, css: '/*hi*/ @keyframes k {} :host{background:url(https://example.invalid)}' }
  const id = saved(repo, { ...page, card, caution: '주의' })
  saved(repo, { ...page, id })
  assert.equal(repo.get(id).caution, '주의')
  assert.deepEqual(repo.get(id).card, card)
  saved(repo, { ...page, id, caution: '' })
  assert.equal(repo.get(id).caution, undefined)
  repo.exportIn(id,dir)
  repo.exportIn(id,dir)
  for (const suffix of ['', ' (2)']) assert.ok(existsSync(path.join(dir,'계산기'+suffix+'.hanul-addon')))
  assert.throws(() => checkAddonDraft({...page,card:{...card,css:'.card{-webkit-\\61 pp-region:drag}'}}))
})

test('꽃잎은 질문 없이 답변 ID를 전달하고 표시와 본문을 나눈다', () => {
  const sent = composeAddon('내용','answer')
  assert.ok(!sent.includes('어떤 애드온'))
  assert.equal(splitAddon(sent).text,'내용')
  assert.equal(addonTitle(composeAddon('새 대화','').replace(/\s+/g,' ')), '새 대화')
  assert.throws(() => initialRequest([{role:'user', text:sent}] as Message[], 'answerId=answer'))
  assert.ok(splitAddon(sent).label)
})

test('대화 기록 페이지 사이에 메시지가 끼어도 같은 순서를 유지한다', async () => {
  const messages = Array.from({ length: 24 }, (_,i) => ({ id: String(i), text: String(i), role: 'lead' })) as Message[]
  const addons = new Addons({ messages: () => messages, resolveConversation: (id: string) => id } as unknown as AddonDeps)
  const { tools } = addons
  const first = await tools.read_addon_history('c',{answerId:'22'})
  messages.unshift({id:'new',role:'user'} as Message)
  const second = await tools.read_addon_history('c',{answerId:'22',offset:first.next!})
  assert.deepEqual(second.items.map(x=>x.text),['20','21','22'])
  await tools.read_addon_history('c',{answerId:'22'})
  addons.turnFinished('c')
  await assert.rejects(() => tools.read_addon_history('c',{answerId:'22',offset:first.next!}))
})

test('초안 시험 실행 중 표시와 직접 중지·저장·취소', async t => {
  const repository = new AddonRepository(home(t))
  const addons = new Addons({ repository, resolveConversation: (id: string) => id, changed: () => {}, confirmRun: async () => 'once' } as unknown as AddonDeps)
  for (const save of [undefined, true, false]) {
    const id = repository.propose('c', { ...page, uses: { scripts: ['lib/a.js'] }, files: [page.files[0],
      {path:'lib/a.js',content:'setTimeout(()=>{},10000)'}] })
    const result = addons.tools.test_addon('c',{id,file:'lib/a.js'})
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(addons.proposals('c').find(p=>p.id===id)?.testing,['lib/a.js'])
    if (save === undefined) await addons.stop(id)
    else await addons.decide('c',id,save)
    assert.ok((await result).stopped)
    assert.equal(addons.proposals('c').find(p=>p.id===id)?.testing,undefined)
  }
})

test('애드온 탭은 내보내기와 삭제를 나누고 작업을 바꾸면 선택을 비운다', () => {
  const panel = readFileSync('src/renderer/src/addons/AddonsPanel.tsx', 'utf8')
  const tools = panel.slice(panel.indexOf('advanced-explorer-tools'), panel.indexOf('{onClose &&'))
  assert.deepEqual([...tools.matchAll(/\['(\w+)', t\(/g)].map(m => m[1]), ['add', 'import', 'export', 'delete', 'help'])
  assert.match(tools, /<SidebarIcon name=\{icon}/)
  assert.match(tools, /picking && !items.length/)
  assert.match(tools, /aria-pressed=\{picking \? selection\?\.action === icon/)
  assert.match(panel, /selection\?\.action !== action \? \{ action, ids: \[\] } : undefined/)
  assert.match(panel, /selection.action === 'export' \?[\s\S]*?addons.exportMany[\s\S]*? :\s*<button[\s\S]*?ids: selected[\s\S]*?choose\(\)/)
})

test('확인 카드에서 저장한 화면만 실제 애드온 번호와 이름을 돌려준다', async t => {
  const repository = new AddonRepository(home(t))
  const addons = new Addons({ repository, resolveConversation: (id: string) => id, changed: () => {},
    pages: { revoke: () => {} } } as unknown as AddonDeps)
  const draft = repository.propose('c', page)
  assert.equal(repository.list().items.length, 0)
  const saved = await addons.decide('c', draft, true)
  const { id, name } = repository.list().items[0]
  assert.notEqual(id, draft)
  assert.deepEqual(saved, { id, name })
  const edit = repository.propose('c', { ...page, id, name: '새 계산기' })
  assert.deepEqual(await addons.decide('c', edit, true), { id, name: '새 계산기' })
  assert.equal(await addons.decide('c', repository.propose('c', page), false), undefined)
  const script = repository.propose('c', { name: 's', kind: 'script', entry: 'a.js', files: [{ path: 'a.js', content: '1' }] })
  assert.equal(await addons.decide('c', script, true), undefined)
})

test('AI 실행과 시험은 허용 후 시작·종료만 알리고 직접 실행은 제외한다', async t => {
  const repository = new AddonRepository(home(t))
  const events: Parameters<AddonDeps['onRun']>[0][] = []
  let allow = false
  const addons = new Addons({ repository, resolveConversation: (id: string) => id, changed: () => {},
    confirmRun: async () => allow ? 'once' : 'deny', onRun: (event: typeof events[number]) => {
      events.push(event)
      if (!event.result && event.name === 'stop') void addons.stop(event.id)
    } } as unknown as AddonDeps)
  for (const tool of ['run_addon', 'test_addon'] as const) {
    for (const name of ['ok', 'stop', 'fail']) {
      const content = name === 'stop' ? 'setInterval(()=>{},1000)' : name === 'fail' ? 'process.exit(3)' : 'console.log("ok")'
      const item = { name, kind: 'script', entry: 'a.js', files: [{ path: 'a.js', content }] }
      const id = tool === 'run_addon' ? saved(repository, item) : repository.propose('c', item)
      events.length = 0
      allow = false
      await assert.rejects(addons.tools[tool]('c', { id }))
      assert.equal(events.length, 0)
      allow = true
      const result = await addons.tools[tool]('c', { id })
      assert.equal(events.length, 2)
      assert.deepEqual(events[0], { conversationId: 'c', id, name, runId: events[0].runId })
      assert.deepEqual(events[1], { ...events[0], result })
      if (name === 'stop') assert.equal(result.stopped, true)
      else assert.equal(result.exitCode, name === 'fail' ? 3 : 0)
      if (name === 'ok' && tool === 'run_addon') {
        await addons.run(id)
        assert.equal(events.length, 2)
      }
    }
  }
})

for (const enabled of [false, true]) test('항상 허용 ' + (enabled ? '켬' : '끔') + ' 내 애드온과 가져온 애드온 실행·수정·시험', async t => {
  let on = enabled, asks = 0
  const offered: boolean[] = []
  const dir = home(t), repository = new AddonRepository(dir, () => on)
  const addons = new Addons({ repository, resolveConversation: (id: string) => id, changed: () => {},
    confirmRun: async (_options: unknown, always: boolean) => { asks++; offered.push(always); return 'once' }
  } as unknown as AddonDeps)
  const script = { name: 's', kind: 'script', entry: 'a.js', files: [{ path: 'a.js', content: '1' }] }
  const local = saved(repository, script)
  const file = path.join(dir, 'test.hanul-addon')
  repository.exportTo(local, file)
  const imported = repository.importFrom(file)
  for (const id of [local, imported]) {
    asks = 0
    const expected = on && id === local ? 0 : 1
    await addons.run(id)
    assert.equal(asks, expected)
    await addons.tools.run_addon('c', { id })
    assert.equal(asks, expected)
    writeFileSync(path.join(repository.dir(id), 'a.js'), '2')
    await addons.tools.run_addon('c', { id })
    assert.equal(asks, expected * 2)
    const draft = repository.propose('c', { ...script, id })
    await addons.tools.test_addon('c', { id: draft })
    assert.equal(asks, expected * 3)
    // 가져온 애드온은 항상 허용에서 빠지므로 버튼도 주지 않는다
    assert.deepEqual(offered.splice(0), Array(expected * 3).fill(id === local))
  }
  asks = 0
  await addons.tools.test_addon('c', { id: repository.propose('c', script) })
  assert.equal(asks, on ? 0 : 1)
  on = false
  asks = 0
  await addons.allow(local)
  assert.equal(asks, enabled ? 1 : 0)
})

test('항상 허용 중에도 열기 직전 내용이 바뀌면 중단한다', async t => {
  const repository = new AddonRepository(home(t), () => true)
  const addons = new Addons({ repository, pages: { open: () => 'url', partition: () => 'partition' } } as unknown as AddonDeps)
  const id = saved(repository, { ...page, uses: { scripts: ['lib/a.js'] } })
  assert.ok(await addons.openPage(id))
  const pending = addons.openPage(id)
  writeFileSync(path.join(repository.dir(id), 'index.html'), 'changed')
  await assert.rejects(pending)
})

const runnable = { name: 's', kind: 'script', entry: 'a.js', files: [{ path: 'a.js', content: '1' }] }

test('실행 결과는 재시작·수정 뒤에도 허용과 내보내기에 섞이지 않는다', t => {
  const root = home(t), repo = new AddonRepository(root), id = saved(repo, runnable)
  repo.approve(id, repo.get(id).revision)
  const output = path.join(repo.dir(id), 'out.txt')
  for (let i = 0; i < 4; i++) {
    writeFileSync(output, String(i))
    new AddonRepository(root).approved(id)
  }
  saved(repo, { ...runnable, id, files: [{ path: 'helper.js', content: '2' }] })
  assert.equal(readFileSync(output, 'utf8'), '3')
  const file = path.join(root, 'export')
  repo.exportTo(id, file)
  const copy = repo.importFrom(file)
  assert.deepEqual(repo.read(copy).files.map(f => f.path).sort(), ['a.js', 'helper.js'])
  repo.approve(copy, repo.get(copy).revision)
  writeFileSync(path.join(repo.dir(copy), 'out.txt'), '4')
  repo.approved(copy)
})

test('목록 밖 entry와 scripts도 변경을 감지하고 허용 때 목록에 추가한다', t => {
  const repo = new AddonRepository(home(t)), id = saved(repo, runnable)
  const put = (name: string, data: string) => writeFileSync(path.join(repo.dir(id), name), data)
  repo.approve(id, repo.get(id).revision)
  put('b.js', '2')
  put('out.txt', '1')
  put('addon.json', JSON.stringify({ ...repo.manifest(id), entry: 'b.js' }))
  assert.equal(repo.get(id).needsApproval, true)
  const before = repo.get(id).revision
  put('b.js', '3')
  assert.throws(() => repo.approve(id, before))
  repo.approve(id, repo.get(id).revision)
  put('out.txt', '2')
  repo.approved(id)
  put('b.js', '4')
  assert.throws(() => repo.approved(id))
  put('addon.json', JSON.stringify({ ...repo.manifest(id), entry: 'a.js' }))
  assert.ok(repo.read(id).files.some(f => f.path === 'b.js'))
  const p = saved(repo, page)
  writeFileSync(path.join(repo.dir(p), 'run.js'), '1')
  writeFileSync(path.join(repo.dir(p), 'addon.json'), JSON.stringify({ ...repo.manifest(p), uses: { scripts: ['run.js'] } }))
  repo.approve(p, repo.get(p).revision)
  writeFileSync(path.join(repo.dir(p), 'run.js'), '2')
  assert.throws(() => repo.approved(p))
  put('c.js', '5')
  saved(repo, { ...runnable, id, entry: 'c.js', files: [] })
  repo.approve(id, repo.get(id).revision)
  put('c.js', '6')
  assert.throws(() => repo.approved(id))
})

test('자료가 없어지면 한 번만 다시 묻고 허용 뒤에는 추적하지 않는다', t => {
  const root = home(t), repo = new AddonRepository(root)
  const id = saved(repo, { ...runnable, files: [...runnable.files, { path: 'data.txt', content: 'old' }] })
  const data = path.join(repo.dir(id), 'data.txt')
  repo.approve(id, repo.get(id).revision)
  rmSync(data)
  assert.equal(repo.list().items[0].needsApproval, true)
  assert.throws(() => repo.approved(id))
  repo.approve(id, repo.get(id).revision)
  new AddonRepository(root).approved(id)
  writeFileSync(data, 'new')
  assert.equal(new AddonRepository(root).approved(id).files.has('data.txt'), false)
})

test('사라진 자료는 내보내기·초안 시험·수정 저장에서 제외한다', t => {
  const root = home(t), repo = new AddonRepository(root)
  const id = saved(repo, { ...runnable, files: [...runnable.files, { path: 'data.txt', content: 'old' }] })
  const data = path.join(repo.dir(id), 'data.txt')
  rmSync(data)
  const file = path.join(root, 'export')
  repo.exportTo(id, file)
  assert.deepEqual(repo.read(repo.importFrom(file)).files, runnable.files)
  const edit = repo.propose('c', { ...runnable, id, files: [] })
  const trial = repo.trial(edit, mine).prepare()
  try {
    assert.equal(existsSync(path.join(trial.dir, 'data.txt')), false)
    assert.equal(readFileSync(path.join(trial.dir, 'a.js'), 'utf8'), '1')
  } finally { trial.clean() }
  repo.decide(edit, mine, true)
  writeFileSync(data, 'new')
  assert.deepEqual(repo.read(id).files, runnable.files)
})

test('실행 파일이 없어도 목록은 유지하고 해당 스크립트 실행 때 실패한다', async t => {
  const repo = new AddonRepository(home(t))
  for (const [id, script] of [[saved(repo, runnable), 'a.js'], [saved(repo, { ...page, uses: { scripts: ['lib/a.js'] } }), 'lib/a.js']]) {
    repo.approve(id, repo.get(id).revision)
    const file = path.join(repo.dir(id), script)
    rmSync(file)
    assert.deepEqual(repo.list().broken, [])
    assert.equal(repo.get(id).needsApproval, true)
    repo.approve(id, repo.get(id).revision)
    assert.equal(repo.approved(id).files.has(script), false)
    await assert.rejects(new AddonScripts().run(id, repo.dir(id), script, null), { code: 'ENOENT' })
    writeFileSync(file, '2')
    assert.equal(repo.get(id).needsApproval, true)
  }
})

test('기록 없는 폴더는 첫 허용 때 파일 목록을 고정한다', t => {
  const root = home(t), id = saved(new AddonRepository(root), runnable)
  rmSync(path.join(root, 'addon-data', 'state.json'))
  const repo = new AddonRepository(root)
  repo.approve(id, repo.get(id).revision)
  writeFileSync(path.join(repo.dir(id), 'out.txt'), '1')
  new AddonRepository(root).approved(id)
})

test('원본 삭제는 시험한 수정 초안과 요청만 지운다', t => {
  const root = home(t), repo = new AddonRepository(root), id = saved(repo, runnable)
  const other = repo.propose('c', page, 'keep')
  const edit = repo.propose('c', { ...runnable, id }, 'remove')
  repo.trial(edit, mine).record(true)
  repo.remove(id)
  assert.deepEqual(repo.proposals(mine).map(d => d.id), [other])
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, 'addon-data/state.json'), 'utf8')).requests, { [other]: 'keep' })
})

test('다른 초안이 원본을 바꾸면 저장을 거절하고 초안을 남긴다', t => {
  const repo = new AddonRepository(home(t)), id = saved(repo, runnable)
  const edit = repo.propose('c', { ...runnable, id })
  saved(repo, { ...runnable, id, files: [{ path: 'a.js', content: '2' }] })
  assert.throws(() => repo.decide(edit, mine, true))
  assert.equal(repo.proposals(mine)[0].id, edit)
  assert.equal(repo.read(id).files[0].content, '2')
})

test('두 번째 삭제 실패 때 첫 항목은 확인 대상과 선택에서 빠진다', async () => {
  const panel = readFileSync('src/renderer/src/addons/AddonsPanel.tsx', 'utf8')
  const body = panel.split("change('삭제', async () => {")[1].split('})}>{')[0]
  const remove = new Function('api', 'editing', 'items', 'select', 'setEditing', 'return (async () => {' + body + '})()')
  const ids = ['a', 'b', 'c'], items = ids.map(id => ({ id, name: id }))
  let selected = { ids }, editing = { ids, addon: { name: 'a, b, c' } }
  await assert.rejects(remove({ invoke: async (_: string, id: string) => { if (id === 'b') throw Error('failed') } },
    editing, items, (v: typeof selected) => { selected = v }, (v: typeof editing) => { editing = v }), /failed/)
  assert.deepEqual(selected.ids, ['b', 'c'])
  assert.deepEqual(editing.ids, selected.ids)
  assert.equal(editing.addon.name, 'b, c')
})

test('항상 허용을 선택한 실행은 개별 허용으로 남지 않는다', async t => {
  let on = false
  const repository = new AddonRepository(home(t), () => on)
  const addons = new Addons({ repository, changed: () => {}, confirmRun: async () => { on = true; return 'always' } } as unknown as AddonDeps)
  const id = saved(repository, { name: 's', kind: 'script', entry: 'a.js', files: [{ path: 'a.js', content: '1' }] })
  await addons.run(id)
  assert.ok(on)
  on = false
  assert.equal(repository.get(id).needsApproval, true)
})
