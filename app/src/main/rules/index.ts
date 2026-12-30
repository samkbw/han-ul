import { t } from '../../shared/i18n'
import { usageBody, type UsageRules } from './usageSection'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { KEEP_BACKUPS } from '../store/backups'
import { homedir } from 'node:os'
import path from 'node:path'
import type { DB } from '../store/db'
import { log, logOpSync } from '../log'
import { events } from '../events'
import { RULE_ACTIONS, RULE_TARGETS, actionTexts, analyze, clean, isImportLine, joinNew, saveTexts, withoutParagraphs } from './state'
import type { RuleAction, RuleTarget } from './state'

export type { RuleAction, RuleState, RuleTarget } from './state'

/**
 * 전역 규칙: Codex가 스스로 읽는 `~/.codex/AGENTS.md`(AGENTS.override.md가 있으면 그것만 읽음)와 Claude가 읽는 `~/.claude/CLAUDE.md`.
 * CLAUDE.md의 `@~/.codex/AGENTS.md` 줄(공식 import)로 두 AI가 같은 파일을 읽게 할 수 있다. 프로젝트 규칙은 같은 방식으로 `@AGENTS.md`.
 * 상태(합쳐짐·원본 남김·따로·한쪽만·없음)는 저장하지 않고 매번 파일 내용으로 정한다(state.ts).
 * 처음 실행 질문(merge_choice·asked)과 한울 DB에만 남은 이전 전역 규칙(legacy)만 DB에 둔다.
 */
export type MergeChoice = 'delete' | 'keep' | 'skip'
export const IMPORT_LINE = '@~/.codex/AGENTS.md'
export const PROJECT_IMPORT_LINE = '@AGENTS.md'
const read = (file: string) => existsSync(file) ? readFileSync(file, 'utf8') : null

export type RuleTexts = { claude: string | null; codex: string | null }
interface Pair { claude: string; codex: string; importLine: string; scope: 'global' | 'project' }
interface Backup { id: string; original: string; backup: string; createdAt: number }

export class Rules {
  /** 한울이 마지막으로 보여 준 파일 내용: 그 사이 밖에서 바뀌었으면 덮어쓰지 않는다 */
  private seen = new Map<string, string | null>()
  constructor(private db: DB, private userData: string, private home = homedir()) {
    // 이전 방식(한울 DB에 합친 글 저장)으로 합쳤던 사용자는 파일 내용이 DB에도 있어 겹친다: 새 방식으로 다시 묻는다
    const row = this.db.prepare('SELECT text, merge_choice AS choice FROM rules WHERE id=1').get() as { text: string; choice: MergeChoice | null }
    if (row.text.trim() && (row.choice === 'delete' || row.choice === 'keep')) {
      this.db.prepare('UPDATE rules SET asked=0 WHERE id=1').run()
      log.info('rules', 'legacy merged rules found in app storage: asking again with the file-based options')
    }
  }
  files() {
    return { codex: path.join(this.home, '.codex', 'AGENTS.md'), override: path.join(this.home, '.codex', 'AGENTS.override.md'),
      claude: path.join(this.home, '.claude', 'CLAUDE.md'), backupDir: path.join(this.userData, 'rule-backups') }
  }
  private globalPair(): Pair { const f = this.files(); return { claude: f.claude, codex: f.codex, importLine: IMPORT_LINE, scope: 'global' } }
  private projectPair(root: string): Pair {
    if (typeof root !== 'string' || !root) throw new Error(t('ai:folderMissing'))
    return { claude: path.join(root, 'CLAUDE.md'), codex: path.join(root, 'AGENTS.md'), importLine: PROJECT_IMPORT_LINE, scope: 'project' }
  }
  private pairTexts(p: Pair) { return { claude: read(p.claude), codex: read(p.codex) } }
  /** 두 파일을 지금 읽어 상태를 정한다(읽은 내용은 밖에서 바뀌었는지 비교하려고 기억한다) */
  private pairSnapshot(p: Pair) {
    const { claude, codex } = this.pairTexts(p)
    this.seen.set(p.claude, claude); this.seen.set(p.codex, codex)
    const backups = (this.db.prepare('SELECT id, original, backup, created_at AS createdAt FROM rule_backups').all() as Backup[])
      .filter(b => b.original === p.claude || b.original === p.codex)
    return { ...analyze(claude, codex, p.importLine), files: { claude: p.claude, codex: p.codex }, texts: { claude, codex }, importLine: p.importLine, backups }
  }
  snapshot() {
    const row = this.db.prepare('SELECT text, merge_choice AS choice, asked FROM rules WHERE id=1').get() as { text: string; choice: MergeChoice | null; asked: number }
    const f = this.files(), pair = this.pairSnapshot(this.globalPair())
    const sources = [{ file: f.claude, text: pair.texts.claude }, { file: f.codex, text: pair.texts.codex }].filter((s): s is { file: string; text: string } => s.text !== null)
    return { ...pair, choice: row.choice, asked: !!row.asked, sources,
      /** 이전 방식으로 한울 DB에만 있는 규칙(아직 파일로 옮기지 않음). 옮기기 전까지 실행할 때 넣는다. */
      legacy: row.text,
      /** 있으면 Codex는 AGENTS.md 대신 이 파일만 읽는다(공식) */
      override: existsSync(f.override) ? f.override : null, backupDir: f.backupDir }
  }
  project(root: string) {
    const pair = this.projectPair(root)
    const override = path.join(root, 'AGENTS.override.md')
    return { ...this.pairSnapshot(pair), override: existsSync(override) ? override : null }
  }
  reviewPair(root: string | null) {
    const pair = root === null ? this.globalPair() : this.projectPair(root)
    const override = root === null ? this.files().override : path.join(root, 'AGENTS.override.md')
    const texts = this.pairTexts(pair), legacy = root === null ? this.legacy() : ''
    const { state } = analyze(texts.claude, texts.codex, pair.importLine)
    return { texts, legacy, override: existsSync(override), merging: (state !== 'none' && state !== 'merged') || !!legacy.trim() }
  }
  comparisonSources(root: string | null): { label: string; body: string; file?: string }[] {
    const sources: { label: string; body: string; file?: string }[] = []
    const addPair = (label: string, pair: Pair, override: string) => {
      const { claude, codex } = this.pairTexts(pair)
      const priority = read(override)
      if (claude !== null) sources.push({ label: `${label} CLAUDE.md`, body: claude, file: pair.claude })
      if (priority !== null) sources.push({ label: t('ai:override', { label: label }), body: priority, file: override })
      const importedByClaude = clean(claude ?? '').split('\n').some(line => line.trim() === pair.importLine)
      if (codex !== null && (priority === null || importedByClaude))
        sources.push({ label: t('ai:agents', { label: label, suffix: priority === null ? '' : t('ai:claudeImport') }), body: codex, file: pair.codex })
    }
    addPair(t('ai:global'), this.globalPair(), this.files().override)
    if (root !== null) addPair(t('ai:project'), this.projectPair(root), path.join(root, 'AGENTS.override.md'))
    const legacy = this.legacy()
    if (legacy.trim()) sources.push({ label: t('ai:oldRules'), body: legacy })
    return sources
  }
  applyShared(root: string | null, text: string, confirmed: boolean, expected: { claude: string | null; codex: string | null; legacy?: string }): void {
    const pair = root === null ? this.globalPair() : this.projectPair(root)
    logOpSync('rules', `apply shared ${pair.scope}`, () => {
      const override = root === null ? this.files().override : path.join(root, 'AGENTS.override.md')
      if (existsSync(override)) throw new Error(t('ai:overrideActive'))
      const claude = read(pair.claude), codex = read(pair.codex)
      const legacy = root === null ? this.legacy() : ''
      if (claude !== expected.claude || codex !== expected.codex || (expected.legacy !== undefined && legacy !== expected.legacy))
        throw new Error(t('ai:rulesChanged'))
      if (typeof text !== 'string' || !text.trim()) throw new Error(t('ai:noRules'))
      const state = analyze(claude, codex, pair.importLine).state
      const merging = state !== 'merged' && state !== 'none' || !!legacy.trim()
      if (merging && confirmed !== true) throw new Error(t('ai:confirmMerge'))
      const imports = (claude ?? '').split(/\r?\n/).filter(line => isImportLine(line) && line.trim() !== pair.importLine)
      this.writeAll(pair, { codex: text.trim() + '\n', claude: [pair.importLine, ...imports].join('\n') + '\n' })
      if (legacy.trim()) this.db.prepare("UPDATE rules SET text='' WHERE id=1").run()
    })
    events.emit('rules.changed', { scope: pair.scope })
  }
  /** 전역 규칙 저장. 저장할 곳은 지금 파일 상태에서 고를 수 있는 곳만 된다(state.ts) */
  save(text: string, target: RuleTarget = 'codex', expected?: RuleTexts | null): boolean { return this.saveTo(this.globalPair(), text, target, expected) }
  saveProject(root: string, text: string, target: RuleTarget = 'codex', expected?: RuleTexts | null): boolean { return this.saveTo(this.projectPair(root), text, target, expected) }
  /** expected: 편집을 시작할 때 보여 준 내용. 지금 파일과 다르면 쓰지 않고 false를 준다(seen은 다른 창이 다시 읽어도 바뀌어 쓰지 않음). null이면 사용자가 고른 덮어쓰기 */
  private saveTo(p: Pair, text: string, target: RuleTarget, expected?: RuleTexts | null): boolean {
    if (typeof text !== 'string') throw new Error(t('ai:enterRules'))
    if (!RULE_TARGETS.includes(target)) throw new Error(t('ai:chooseRules'))
    const saved = logOpSync('rules', `save ${p.scope} ${target}`, () => {
      const now = this.pairTexts(p)
      if (expected === undefined) { this.check(p.claude); this.check(p.codex) }
      else {
        if (expected && (now.claude !== expected.claude || now.codex !== expected.codex)) {
          log.info('rules', `save ${p.scope} ${target} stopped: changed outside`)
          return false
        }
        this.seen.set(p.claude, now.claude); this.seen.set(p.codex, now.codex)
      }
      this.writeAll(p, saveTexts(now.claude, now.codex, p.importLine, text, target))
      return true
    })
    if (saved) events.emit('rules.changed', { scope: p.scope })
    return saved
  }
  /** 상태 바꾸기(합치기·원본 남김·따로 두기·겹친 줄 지우기). 쓰기 전 백업한다 */
  change(action: RuleAction): void { this.changePair(this.globalPair(), action) }
  changeProject(root: string, action: RuleAction): void { this.changePair(this.projectPair(root), action) }
  private changePair(p: Pair, action: RuleAction): void {
    if (!RULE_ACTIONS.includes(action)) throw new Error(t('ai:chooseAction'))
    logOpSync('rules', `change ${p.scope} ${action}`, () => {
      this.check(p.claude); this.check(p.codex)
      // 합칠 때는 한울에만 남은 이전 전역 규칙도 파일로 옮긴다
      const legacy = p.scope === 'global' && (action === 'merge' || action === 'keepOriginal') ? this.legacy() : ''
      this.writeAll(p, actionTexts(read(p.claude), read(p.codex), p.importLine, action, legacy))
      if (legacy) this.db.prepare("UPDATE rules SET text='' WHERE id=1").run()
    })
    events.emit('rules.changed', { scope: p.scope })
  }
  /** 처음 실행 질문의 답. 'delete' = 하나로 합치기, 'keep' = 따로 두기(이전 규칙은 두 파일에), 'skip' = 나중에 */
  merge(choice: MergeChoice): void {
    if (!['delete', 'keep', 'skip'].includes(choice)) throw new Error(t('ai:chooseMerge'))
    logOpSync('rules', `first-run ${choice}`, () => {
      const p = this.globalPair()
      this.check(p.codex); this.check(p.claude)
      const legacy = this.legacy(), claude = read(p.claude), codex = read(p.codex)
      const a = analyze(claude, codex, p.importLine)
      if (choice === 'delete' && a.actions.includes('merge')) this.writeAll(p, actionTexts(claude, codex, p.importLine, 'merge', legacy))
      else if (choice === 'delete' && a.state === 'none' && legacy.trim()) this.writeAll(p, saveTexts(claude, codex, p.importLine, joinNew(codex ?? '', legacy), 'merged'))
      else if (choice === 'delete' && legacy.trim()) this.writeAll(p, { claude: null, codex: joinNew(codex ?? '', legacy) })
      else if (choice === 'keep' && legacy.trim()) {
        // 따로 두기: 한울에만 있던 규칙은 두 파일 모두에 넣는다(CLAUDE.md가 import로 이미 읽으면 AGENTS.md에만)
        const imports = a.state === 'merged' || a.state === 'mergedKeep'
        this.writeAll(p, { codex: joinNew(codex ?? '', legacy), claude: imports ? null : joinNew(claude ?? '', legacy) })
      }
      if (choice !== 'skip') this.db.prepare("UPDATE rules SET text='' WHERE id=1").run()
      this.db.prepare('UPDATE rules SET asked=1, merge_choice=? WHERE id=1').run(choice)
    })
    events.emit('rules.changed', { scope: 'global' })
  }
  /** 백업으로 되돌린다. 지금 파일은 먼저 백업하므로 잃지 않는다. */
  restore(id: string): void {
    let scope: 'global' | 'project' = 'global'
    logOpSync('rules', 'restore backup', () => {
      const row = this.db.prepare('SELECT original, backup FROM rule_backups WHERE id=?').get(id) as { original: string; backup: string } | undefined
      if (!row) throw new Error(t('ai:backupMissing'))
      if (!existsSync(row.backup)) throw new Error(t('ai:backupFileMissing', { file: row.backup }))
      const g = this.globalPair()
      if (row.original !== g.claude && row.original !== g.codex) scope = 'project'
      this.backup(row.original)
      mkdirSync(path.dirname(row.original), { recursive: true })
      copyFileSync(row.backup, row.original)
      this.seen.set(row.original, read(row.original))
      log.info('rules', `restored ${row.original} from ${row.backup}`)
      this.pruneBackups(row.original)
    })
    events.emit('rules.changed', { scope })
  }
  private legacy(): string { return (this.db.prepare('SELECT text FROM rules WHERE id=1').get() as { text: string }).text }
  private check(file: string): void {
    if (!this.seen.has(file)) throw new Error(t('ai:readRules'))
    if (this.seen.get(file) !== read(file)) throw new Error(t('ai:externalChange', { file: file }))
  }
  /** 두 파일을 먼저 모두 확인한 뒤 쓴다(null은 건드리지 않음). AGENTS.md를 먼저 써서 import가 빈 파일을 가리키는 순간을 줄인다 */
  private writeAll(p: Pair, t: { claude: string | null; codex: string | null }): void {
    this.check(p.claude); this.check(p.codex)
    if (t.codex !== null) this.write(p.codex, t.codex)
    if (t.claude !== null) this.write(p.claude, t.claude)
  }
  /** 전역 규칙 파일(AGENTS.md): 사용량 묶음이 들어 있는 곳 */
  globalRulesFile(): string { return this.globalPair().codex }
  /** 전역 규칙의 사용량 묶음(읽은 내용은 밖에서 바뀌었는지 비교하려고 기억한다) */
  usage(): UsageRules {
    const file = this.globalRulesFile(), text = read(file)
    this.seen.set(file, text)
    return { file, body: usageBody(text ?? '') }
  }
  /** 사용량 규칙 검토에서 고친 여러 규칙 파일을 한 번에 쓴다(각각 백업). 하나라도 실패하면 이미 쓴 파일을 원래대로 되돌린다 */
  writeReviewed(changes: { file: string; text: string }[]): void {
    const originals: { file: string; text: string | null }[] = []
    logOpSync('rules', `write reviewed ${changes.length} file(s)`, () => {
      try {
        for (const { file, text } of changes) { originals.push({ file, text: read(file) }); this.write(file, text) }
      } catch (error) {
        for (const { file, text } of originals.reverse()) {
          try { if (text !== null) { writeFileSync(file, text, 'utf8'); this.seen.set(file, text) } }
          catch (e) { log.error('rules', `rollback ${file}: ${String(e)}`) }
        }
        throw error
      }
    })
    events.emit('rules.changed', { scope: 'global' })
  }
  private write(file: string, text: string): void {
    if (read(file) === text) return
    this.backup(file)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text, 'utf8')
    this.seen.set(file, text)
    log.info('rules', `wrote ${file} (${Buffer.byteLength(text)} bytes)`)
    this.pruneBackups(file)
  }
  /** Keep the newest KEEP_BACKUPS backups of one file (rows + Han-ul-made files in rule-backups); runs after write/restore so a backup being restored is never removed first. */
  private pruneBackups(file: string): void {
    const started = Date.now()
    const rows = (this.db.prepare('SELECT id, backup, created_at FROM rule_backups WHERE original=?').all(file) as { id: string; backup: string; created_at: number }[])
      .sort((a, b) => b.created_at - a.created_at)
    const dir = path.resolve(this.userData, 'rule-backups')
    let removed = 0
    for (const old of rows.slice(KEEP_BACKUPS)) {
      const own = path.dirname(path.resolve(old.backup)) === dir && /^\d+-[0-9a-f-]{36}\.bak$/i.test(path.basename(old.backup))
      try { if (own && existsSync(old.backup)) unlinkSync(old.backup) }
      catch (error) { log.warn('rules', `backup prune: could not delete ${old.backup}: ${error}`); continue }
      this.db.prepare('DELETE FROM rule_backups WHERE id=?').run(old.id); removed++
    }
    if (removed) log.info('rules', `backup prune ${file}: deleted ${removed} old backups (kept ${KEEP_BACKUPS}) in ${Date.now() - started}ms`)
  }
  /** 쓰기 전 백업(같은 내용의 백업이 이미 있으면 다시 만들지 않는다) */
  private backup(file: string): void {
    if (!existsSync(file)) return
    const bytes = readFileSync(file)
    const rows = this.db.prepare('SELECT backup, created_at FROM rule_backups WHERE original=?').all(file) as { backup: string; created_at: number }[]
    const last = rows.reduce<{ backup: string; created_at: number } | null>((a, b) => !a || b.created_at > a.created_at ? b : a, null)
    if (last && existsSync(last.backup) && readFileSync(last.backup).equals(bytes)) return
    const id = randomUUID(), backup = path.join(this.userData, 'rule-backups', `${Date.now()}-${id}.bak`)
    mkdirSync(path.dirname(backup), { recursive: true })
    copyFileSync(file, backup)
    this.db.prepare('INSERT INTO rule_backups VALUES(?,?,?,?)').run(id, file, backup, Date.now())
    log.info('rules', `backup ${file} -> ${backup}`)
  }
}

/** Claude 메모리 파일을 Claude처럼 읽는다: @ import(상대 경로·~/) 줄을 그 파일 내용으로 바꾼다(공식 최대 깊이 5) */
function readClaudeMemory(file: string, home: string, depth = 0, seen = new Set<string>()): string {
  const text = read(file)
  if (text === null || depth > 5 || seen.has(file)) return ''
  seen.add(file)
  return clean(text).split('\n').map(l => {
    if (!isImportLine(l)) return l
    const ref = l.trim().slice(1)
    const target = ref.startsWith('~/') ? path.join(home, ref.slice(2)) : path.resolve(path.dirname(file), ref)
    return readClaudeMemory(target, home, depth + 1, seen)
  }).join('\n')
}
/** Codex 홈의 규칙: AGENTS.override.md가 있으면 그것만(공식) */
const readCodexHome = (dir: string) => read(path.join(dir, 'AGENTS.override.md')) ?? read(path.join(dir, 'AGENTS.md')) ?? ''

/**
 * 실행할 때 넣을 전역 규칙. 기본 계정은 AI가 규칙 파일을 스스로 읽으므로 한울에만 남은 이전 규칙만 넣는다(겹침 방지).
 * 한울에서 추가한 계정은 자기 설정 폴더의 파일만 읽는다(확인: Claude CLI의 사용자 메모리 = CLAUDE_CONFIG_DIR/CLAUDE.md, 없으면 ~/.claude;
 * Codex = CODEX_HOME/AGENTS.md). 그래서 기본 계정이 읽는 규칙(그 AI 기준)에서 그 계정이 스스로 읽는 문단을 뺀 나머지를 넣는다.
 */
export function launchRules(db: DB, acc: { provider: string; home: string }, home = homedir()): string {
  const legacy = (db.prepare('SELECT text FROM rules WHERE id=1').get() as { text: string }).text
  const own = path.resolve(acc.home).toLowerCase() === path.join(home, `.${acc.provider}`).toLowerCase()
  if (own) return clean(legacy).trim()
  const claude = acc.provider === 'claude'
  const defaults = claude ? readClaudeMemory(path.join(home, '.claude', 'CLAUDE.md'), home) : readCodexHome(path.join(home, '.codex'))
  const self = claude ? readClaudeMemory(path.join(acc.home, 'CLAUDE.md'), home) : readCodexHome(acc.home)
  return withoutParagraphs(joinNew(defaults, legacy), self).trim()
}
