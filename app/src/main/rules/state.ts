/**
 * 규칙 파일 한 쌍(CLAUDE.md + AGENTS.md)의 상태 판단과 상태 바꾸기 글 계산(파일을 읽고 쓰지 않는 순수 함수).
 * 상태는 저장하지 않고 매번 두 파일의 지금 내용으로만 정한다(한울 밖에서 고쳐도 다시 열면 따라간다).
 * 전역: ~/.claude/CLAUDE.md + ~/.codex/AGENTS.md, import 줄 `@~/.codex/AGENTS.md`.
 * 프로젝트: <폴더>/CLAUDE.md + <폴더>/AGENTS.md, import 줄 `@AGENTS.md`.
 */
export type RuleState = 'merged' | 'mergedKeep' | 'separate' | 'claudeOnly' | 'codexOnly' | 'none'
/** 저장할 곳: codex = AGENTS.md, claude = CLAUDE.md, both = 두 파일에 같은 글, merged = AGENTS.md에 쓰고 CLAUDE.md에 import 줄 */
export type RuleTarget = 'codex' | 'claude' | 'both' | 'merged'
/** 상태 바꾸기: merge = 하나로 합치기, keepOriginal = 합치되 원본 남김, split = 따로 두기로 되돌리기, cleanDuplicates = CLAUDE.md의 겹친 줄 지우기 */
export type RuleAction = 'merge' | 'keepOriginal' | 'split' | 'cleanDuplicates'
export const RULE_ACTIONS: RuleAction[] = ['merge', 'keepOriginal', 'split', 'cleanDuplicates']
export const RULE_TARGETS: RuleTarget[] = ['codex', 'claude', 'both', 'merged']

export const clean = (t: string) => t.replace(/^﻿/, '').replace(/\r\n/g, '\n')
const paragraphs = (t: string) => clean(t).split(/\n\s*\n/).map(p => p.trim()).filter(Boolean)
/** 앞 글에 없는 문단만 뒤에 붙인다(같은 글이 두 번 들어가지 않게) */
export function joinNew(...texts: string[]): string {
  const out: string[] = []
  for (const t of texts) for (const p of paragraphs(t)) if (!out.includes(p)) out.push(p)
  return out.length ? out.join('\n\n') + '\n' : ''
}
/** 앞 글에 이미 있는 문단을 뺀 나머지 */
export function withoutParagraphs(text: string, known: string): string {
  const have = new Set(paragraphs(known))
  return paragraphs(text).filter(p => !have.has(p)).join('\n\n')
}
/** Claude import 줄(@경로) */
export const isImportLine = (l: string) => /^[ \t]*@\S+[ \t]*$/.test(l)
const isThe = (l: string, importLine: string) => l.trim() === importLine
/** 글자나 숫자가 있는 줄만 겹침으로 본다(빈 줄·구분선 제외) */
const lineKey = (l: string) => /[\p{L}\p{N}]/u.test(l) ? l.trim() : ''

interface Parts { lines: string[]; hasImport: boolean; otherImports: string[]; body: string }
function parts(claude: string | null, importLine: string): Parts {
  const lines = claude === null ? [] : clean(claude).split('\n')
  return { lines, hasImport: lines.some(l => isThe(l, importLine)),
    otherImports: lines.filter(l => isImportLine(l) && !isThe(l, importLine)),
    body: lines.filter(l => !isImportLine(l)).join('\n').trim() }
}

export interface RuleAnalysis {
  state: RuleState
  /** 이 상태의 문제(쉬운 말) */
  problems: string[]
  /** 이 상태에서 저장할 수 있는 곳. defaultTarget이 null이면 사용자가 골라야 한다 */
  targets: RuleTarget[]
  defaultTarget: RuleTarget | null
  actions: RuleAction[]
  /** CLAUDE.md 자기 글과 AGENTS.md에 같이 있는 줄 */
  duplicates: string[]
}

export function analyze(claude: string | null, codex: string | null, importLine: string): RuleAnalysis {
  const p = parts(claude, importLine)
  const codexKeys = new Set(clean(codex ?? '').split('\n').map(lineKey).filter(Boolean))
  const duplicates = codex === null ? [] : [...new Set(p.lines.filter(l => !isImportLine(l)).map(lineKey).filter(k => k && codexKeys.has(k)))]
  if (p.hasImport && !p.body) return { state: 'merged', duplicates: [], targets: ['codex'], defaultTarget: 'codex', actions: ['split'], problems: [
    'Claude만 위한 규칙도 Codex가 같이 읽습니다.',
    ...(codex === null ? ['CLAUDE.md가 가리키는 AGENTS.md가 아직 없습니다. 저장하면 만들어집니다.'] : [])] }
  if (p.hasImport) return { state: 'mergedKeep', duplicates, targets: ['codex', 'claude'], defaultTarget: 'codex',
    actions: duplicates.length ? ['cleanDuplicates', 'merge', 'split'] : ['merge', 'split'], problems: [
      'Claude는 CLAUDE.md에 남은 글과 AGENTS.md를 둘 다 읽습니다. 같은 규칙이 두 번 들어가고, 한쪽만 고치면 서로 다른 규칙이 섞입니다.',
      ...(duplicates.length ? [`두 파일에 같은 줄이 ${duplicates.length}개 있습니다.`] : []),
      'CLAUDE.md에만 있는 글은 Codex가 읽지 않습니다.'] }
  if (claude !== null && codex !== null) return { state: 'separate', duplicates, targets: ['claude', 'codex', 'both'], defaultTarget: null,
    actions: ['merge', 'keepOriginal'], problems: [
      '각 AI는 자기 파일만 읽습니다. 한쪽만 고치면 두 AI의 규칙이 서로 달라집니다.',
      '고칠 때마다 Claude만·Codex만·둘 다 중에서 골라야 합니다.'] }
  if (claude !== null) return { state: 'claudeOnly', duplicates: [], targets: ['claude', 'codex', 'both'], defaultTarget: 'claude',
    actions: ['merge', 'keepOriginal'], problems: ['CLAUDE.md만 있어 Codex는 이 규칙을 읽지 않습니다. 하나로 합치기를 추천합니다.'] }
  if (codex !== null) return { state: 'codexOnly', duplicates: [], targets: ['codex', 'merged', 'claude', 'both'], defaultTarget: 'codex',
    actions: ['merge'], problems: ['AGENTS.md만 있어 Claude는 이 규칙을 읽지 않습니다. 하나로 합치기를 추천합니다.'] }
  return { state: 'none', duplicates: [], targets: ['merged', 'codex', 'claude', 'both'], defaultTarget: 'merged', actions: [],
    problems: ['규칙 파일이 없습니다. 저장하면 고른 방식대로 만듭니다(하나로 합치기 추천).'] }
}

/** 저장할 글(이 상태에서 고를 수 없는 곳이면 오류). 결과의 null은 그 파일을 건드리지 않는다는 뜻 */
export function saveTexts(claude: string | null, codex: string | null, importLine: string, text: string, target: RuleTarget): { claude: string | null; codex: string | null } {
  const a = analyze(claude, codex, importLine)
  if (!a.targets.includes(target)) throw new Error('지금 규칙 상태에서는 그곳에 저장할 수 없습니다. 화면을 다시 열어 주세요.')
  if (target === 'codex') return { claude: null, codex: text }
  if (target === 'claude') return { claude: text, codex: null }
  if (target === 'both') return { claude: text, codex: text }
  const p = parts(claude, importLine)
  return { codex: text, claude: p.hasImport ? null : claude === null ? importLine + '\n' : `${importLine}\n${clean(claude)}` }
}

/** 상태 바꾸기 글. extra = 함께 옮길 글(한울에만 남은 이전 전역 규칙). null은 그 파일을 건드리지 않는다는 뜻 */
export function actionTexts(claude: string | null, codex: string | null, importLine: string, action: RuleAction, extra = ''): { claude: string | null; codex: string | null } {
  const a = analyze(claude, codex, importLine)
  if (!a.actions.includes(action)) throw new Error('지금 규칙 상태에서는 할 수 없는 일입니다. 화면을 다시 열어 주세요.')
  const p = parts(claude, importLine)
  if (action === 'merge') // Claude 전용 import 줄(@...)은 Codex가 읽지 못하므로 CLAUDE.md에 남기고, 나머지 글만 옮긴다
    return { codex: joinNew(codex ?? '', p.body, extra), claude: [importLine, ...p.otherImports].join('\n') + '\n' }
  if (action === 'keepOriginal')
    return { codex: joinNew(codex ?? '', p.body, extra), claude: p.hasImport ? null : `${importLine}\n${clean(claude ?? '')}` }
  if (action === 'split') { // import 줄을 빼고 AGENTS.md 내용을 CLAUDE.md로 복사한다(AGENTS.md는 그대로)
    const kept = p.lines.filter(l => !isThe(l, importLine))
    const imports = kept.filter(isImportLine), body = kept.filter(l => !isImportLine(l)).join('\n')
    const merged = joinNew(body, codex ?? '')
    return { codex: null, claude: [...imports, ...(imports.length && merged ? [''] : []), merged.trimEnd()].join('\n').trim() + '\n' }
  }
  const dup = new Set(a.duplicates)
  const lines = p.lines.filter(l => isImportLine(l) || !dup.has(lineKey(l)))
  return { codex: null, claude: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n' }
}
