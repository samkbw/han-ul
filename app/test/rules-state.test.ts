import './helpers/i18n'
// 규칙 상태 판단·상태별 저장·상태 바꾸기(전역·프로젝트), 추가 계정 실행 규칙. 가짜 HOME·프로젝트 폴더만 쓴다.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { Rules, launchRules } from '../src/main/rules'
import { analyze } from '../src/main/rules/state'
import { openDb } from '../src/main/store/db'

const G = '@~/.codex/AGENTS.md', P = '@AGENTS.md'
function setup() {
  const root = path.resolve(__dirname, '../.tmp-test'); mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(path.join(root, 'rules-state-')), home = path.join(dir, 'home'), proj = path.join(dir, 'proj')
  mkdirSync(path.join(home, '.claude'), { recursive: true }); mkdirSync(path.join(home, '.codex'), { recursive: true }); mkdirSync(proj)
  const db = openDb(':memory:'), rules = new Rules(db, path.join(dir, 'data'), home)
  const f = { gc: path.join(home, '.claude', 'CLAUDE.md'), ga: path.join(home, '.codex', 'AGENTS.md'), pc: path.join(proj, 'CLAUDE.md'), pa: path.join(proj, 'AGENTS.md') }
  const r = (file: string) => existsSync(file) ? readFileSync(file, 'utf8') : null
  return { dir, home, proj, db, rules, f, r, done: async () => { db.close(); await rm(dir, { recursive: true, force: true }) } }
}

test('analyze: every state from file contents only', () => {
  assert.equal(analyze(`${G}\n\n`, 'A\n', G).state, 'merged')
  assert.equal(analyze(`${G}\n@rules/x.md\n`, null, G).state, 'merged') // 다른 @ 줄은 규칙 글이 아니다
  const keep = analyze(`${G}\n같은 줄\nClaude만\n`, '같은 줄\n', G)
  assert.equal(keep.state, 'mergedKeep'); assert.deepEqual(keep.duplicates, ['같은 줄']); assert.ok(keep.actions.includes('cleanDuplicates'))
  assert.equal(keep.defaultTarget, 'codex')
  const sep = analyze('C\n', 'X\n', G)
  assert.equal(sep.state, 'separate'); assert.equal(sep.defaultTarget, null); assert.deepEqual(sep.targets.sort(), ['both', 'claude', 'codex'])
  assert.equal(analyze('C\n', null, G).state, 'claudeOnly')
  assert.equal(analyze(null, 'X\n', G).state, 'codexOnly')
  const none = analyze(null, null, G); assert.equal(none.state, 'none'); assert.equal(none.defaultTarget, 'merged')
  for (const a of [keep, sep, none]) assert.ok(a.problems.length > 0)
  // 프로젝트 import 줄은 따로 판단한다
  assert.equal(analyze(`${P}\n`, 'A', P).state, 'merged'); assert.equal(analyze(`${G}\n`, 'A', P).state, 'separate')
})

test('merged: saves go to AGENTS.md only; split copies back and removes the import', async () => {
  const t = setup()
  try {
    writeFileSync(t.f.gc, `${G}\n@rules/x.md\n`); writeFileSync(t.f.ga, 'A\n')
    assert.equal(t.rules.snapshot().state, 'merged')
    assert.throws(() => t.rules.save('B', 'both'), /저장할 수 없습니다/)
    t.rules.save('B\n'); assert.equal(t.r(t.f.ga), 'B\n'); assert.equal(t.r(t.f.gc), `${G}\n@rules/x.md\n`)
    t.rules.change('split')
    assert.equal(t.r(t.f.gc), '@rules/x.md\n\nB\n'); assert.equal(t.r(t.f.ga), 'B\n')
    assert.equal(t.rules.snapshot().state, 'separate')
  } finally { await t.done() }
})

test('mergedKeep: duplicates listed, clean removes CLAUDE.md copies with backup, restore brings them back', async () => {
  const t = setup()
  try {
    writeFileSync(t.f.gc, `${G}\n# 규칙\n같은 줄\nClaude만\n`); writeFileSync(t.f.ga, '# 규칙\n같은 줄\n')
    const s = t.rules.snapshot()
    assert.equal(s.state, 'mergedKeep'); assert.deepEqual(s.duplicates, ['# 규칙', '같은 줄'])
    t.rules.change('cleanDuplicates')
    assert.equal(t.r(t.f.gc), `${G}\nClaude만\n`)
    const b = t.rules.snapshot().backups.find(x => x.original === t.f.gc)!
    t.rules.restore(b.id); assert.equal(t.r(t.f.gc), `${G}\n# 규칙\n같은 줄\nClaude만\n`)
    // 기본은 AGENTS.md, Claude 파일도 고를 수 있다
    t.rules.snapshot(); t.rules.save('C2\n', 'claude'); assert.equal(t.r(t.f.gc), 'C2\n')
  } finally { await t.done() }
})

test('separate: Claude only / Codex only / both; merge and keepOriginal transitions', async () => {
  const t = setup()
  try {
    writeFileSync(t.f.gc, 'C\n'); writeFileSync(t.f.ga, 'X\n'); t.rules.snapshot()
    t.rules.save('C1\n', 'claude'); assert.equal(t.r(t.f.gc), 'C1\n'); assert.equal(t.r(t.f.ga), 'X\n')
    t.rules.save('X1\n', 'codex'); assert.equal(t.r(t.f.ga), 'X1\n'); assert.equal(t.r(t.f.gc), 'C1\n')
    t.rules.save('B\n', 'both'); assert.equal(t.r(t.f.ga), 'B\n'); assert.equal(t.r(t.f.gc), 'B\n')
    t.rules.save('C\n', 'claude'); t.rules.save('X\n', 'codex')
    t.rules.change('keepOriginal')
    assert.equal(t.r(t.f.gc), `${G}\nC\n`); assert.equal(t.r(t.f.ga), 'X\n\nC\n'); assert.equal(t.rules.snapshot().state, 'mergedKeep')
    t.rules.change('merge')
    assert.equal(t.r(t.f.gc), `${G}\n`); assert.equal(t.r(t.f.ga), 'X\n\nC\n'); assert.equal(t.rules.snapshot().state, 'merged')
  } finally { await t.done() }
})

test('one side / none: save to existing file or create per chosen mode; merge suggested', async () => {
  const t = setup()
  try {
    assert.equal(t.rules.snapshot().state, 'none')
    let s: ReturnType<Rules['project']>
    t.rules.save('N\n', 'merged'); assert.equal(t.r(t.f.ga), 'N\n'); assert.equal(t.r(t.f.gc), `${G}\n`)
    assert.equal(t.rules.snapshot().state, 'merged')
    const p = t.rules.project(t.proj); assert.equal(p.state, 'none')
    t.rules.saveProject(t.proj, 'only claude\n', 'claude'); assert.equal(t.r(t.f.pc), 'only claude\n'); assert.equal(t.r(t.f.pa), null)
    s = t.rules.project(t.proj); assert.equal(s.state, 'claudeOnly'); assert.equal(s.defaultTarget, 'claude'); assert.ok(s.actions.includes('merge'))
    t.rules.changeProject(t.proj, 'merge'); assert.equal(t.r(t.f.pc), `${P}\n`); assert.equal(t.r(t.f.pa), 'only claude\n')
    // Codex만 있는 프로젝트: 합치면 CLAUDE.md를 만든다
    writeFileSync(t.f.pa, 'X\n'); unlinkSync(t.f.pc)
    s = t.rules.project(t.proj); assert.equal(s.state, 'codexOnly')
    t.rules.saveProject(t.proj, 'X2\n'); assert.equal(t.r(t.f.pa), 'X2\n'); assert.equal(t.r(t.f.pc), null)
    t.rules.changeProject(t.proj, 'merge'); assert.equal(t.r(t.f.pc), `${P}\n`); assert.equal(t.r(t.f.pa), 'X2\n')
  } finally { await t.done() }
})

test('state follows outside edits on reopen; stale writes are refused', async () => {
  const t = setup()
  try {
    writeFileSync(t.f.pc, `${P}\n`); writeFileSync(t.f.pa, 'A\n')
    assert.equal(t.rules.project(t.proj).state, 'merged')
    writeFileSync(t.f.pc, 'outside\n')
    assert.equal(t.rules.reviewPair(t.proj).texts.claude, 'outside\n')
    assert.throws(() => t.rules.saveProject(t.proj, 'B'), /밖에서 바뀌었/)
    assert.equal(t.r(t.f.pa), 'A\n')
    assert.equal(t.rules.project(t.proj).state, 'separate')
    assert.throws(() => t.rules.saveProject(t.proj, 'B', 'merged'), /저장할 수 없습니다/)
    t.rules.saveProject(t.proj, 'B\n', 'codex'); assert.equal(t.r(t.f.pa), 'B\n')
    assert.ok(t.rules.project(t.proj).backups.some(b => b.original === t.f.pa))
  } finally { await t.done() }
})

test('launch rules for added accounts: what the default AI reads minus what the account reads itself', async () => {
  const t = setup()
  try {
    const acc = path.join(t.dir, 'acc'); mkdirSync(acc)
    writeFileSync(t.f.ga, 'G1\n\nG2\n'); writeFileSync(t.f.gc, `${G}\n\nClaude만\n`)
    assert.equal(launchRules(t.db, { provider: 'claude', home: path.join(t.home, '.claude') }, t.home), '')
    assert.equal(launchRules(t.db, { provider: 'claude', home: acc }, t.home), 'G1\n\nG2\n\nClaude만')
    assert.equal(launchRules(t.db, { provider: 'codex', home: acc }, t.home), 'G1\n\nG2')
    // 그 계정 폴더가 이미 같은 규칙을 읽으면 다시 넣지 않는다
    writeFileSync(path.join(acc, 'CLAUDE.md'), `${G}\n`); writeFileSync(path.join(acc, 'AGENTS.md'), 'G1\n')
    assert.equal(launchRules(t.db, { provider: 'claude', home: acc }, t.home), 'Claude만')
    assert.equal(launchRules(t.db, { provider: 'codex', home: acc }, t.home), 'G2')
    // 따로 두기: Claude 계정에는 Codex 파일을 넣지 않는다
    writeFileSync(t.f.gc, 'C\n'); rmAcc(acc)
    assert.equal(launchRules(t.db, { provider: 'claude', home: acc }, t.home), 'C')
  } finally { await t.done() }
})
function rmAcc(acc: string) { for (const n of ['CLAUDE.md', 'AGENTS.md']) { const p = path.join(acc, n); if (existsSync(p)) unlinkSync(p) } }

test('shared rules require merge confirmation and reject stale drafts and overrides', async () => {
  const s = setup()
  try {
    writeFileSync(s.f.pc, 'Claude rule\n@other.md\n')
    writeFileSync(s.f.pa, 'Codex rule\n')
    const original = s.rules.project(s.proj)
    assert.throws(() => s.rules.applyShared(s.proj, 'Shared rules', false, original.texts), /먼저 확인/)
    assert.equal(s.r(s.f.pa), 'Codex rule\n')
    writeFileSync(path.join(s.proj, 'AGENTS.override.md'), 'Override\n')
    const sources = s.rules.comparisonSources(s.proj)
    assert.ok(sources.some(rule => rule.label === '프로젝트 AGENTS.override.md (Codex 우선)' && rule.body === 'Override\n'))
    assert.ok(!sources.some(rule => rule.label === '프로젝트 AGENTS.md'))
    assert.throws(() => s.rules.applyShared(s.proj, 'Shared rules', true, original.texts), /override/)
    unlinkSync(path.join(s.proj, 'AGENTS.override.md'))
    s.rules.applyShared(s.proj, 'Shared rules', true, original.texts)
    assert.equal(s.r(s.f.pc), '@AGENTS.md\n@other.md\n')
    assert.equal(s.r(s.f.pa), 'Shared rules\n')
    assert.throws(() => s.rules.applyShared(s.proj, 'Old draft', true, original.texts), /바뀌었습니다/)
    const updated = s.rules.project(s.proj)
    assert.equal(updated.backups.length, 2)
    s.rules.applyShared(s.proj, 'New draft', false, updated.texts)
    assert.equal(s.r(s.f.pa), 'New draft\n')
  } finally { await s.done() }
})

test('a save compares with what the editing window showed even after another window reads the file again', async () => {
  const t = setup()
  try {
    writeFileSync(t.f.pa, 'A\n'); writeFileSync(t.f.ga, 'A\n')
    const shown = t.rules.project(t.proj).texts, globalShown = t.rules.snapshot().texts
    writeFileSync(t.f.pa, 'outside\n'); writeFileSync(t.f.ga, 'outside\n')
    const latest = t.rules.project(t.proj).texts, globalLatest = t.rules.snapshot().texts
    assert.equal(t.rules.saveProject(t.proj, 'mine\n', 'codex', shown), false)
    assert.equal(t.rules.save('mine\n', 'codex', globalShown), false)
    assert.equal(t.r(t.f.pa), 'outside\n'); assert.equal(t.r(t.f.ga), 'outside\n')
    t.rules.saveProject(t.proj, 'mine\n', 'codex', latest); t.rules.save('mine\n', 'codex', globalLatest)
    assert.equal(t.r(t.f.pa), 'mine\n'); assert.equal(t.r(t.f.ga), 'mine\n')
    // 덮어쓰기는 읽은 뒤 또 바뀐 파일도 백업하고 쓴다
    writeFileSync(t.f.pa, 'newest\n')
    assert.equal(t.rules.saveProject(t.proj, 'forced\n', 'codex', null), true)
    assert.equal(t.r(t.f.pa), 'forced\n')
    assert.ok(t.rules.project(t.proj).backups.some(b => b.original === t.f.pa && readFileSync(b.backup, 'utf8') === 'newest\n'))
    // 밖에서 하나로 합쳐졌으면 CLAUDE.md에 덮어써 연결을 끊지 않는다
    writeFileSync(t.f.pc, `${P}\n`)
    assert.throws(() => t.rules.saveProject(t.proj, 'x\n', 'claude', null), /저장할 수 없습니다/)
    assert.equal(t.r(t.f.pc), `${P}\n`)
  } finally { await t.done() }
})
