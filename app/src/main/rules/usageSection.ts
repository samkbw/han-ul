import { t } from '../../shared/i18n'
// 사용량 규칙 = 전역 규칙(AGENTS.md) 안의 "# 사용량" 묶음. 한울 밖(Codex CLI·VS Code)에서도 같이 적용되도록 별도 파일을 두지 않는다.
// 여기는 묶음 찾기·바꾸기와 기본값 읽기만 한다(파일 쓰기는 Rules).
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { applyEdits, type RuleEdit } from './usageReview'

export const USAGE_HEADING = '# 사용량'
import { i18n } from '../../shared/i18n'
export type UsageRules = { file: string; body: string }

/** before + 묶음 + after. 묶음은 제목 줄부터 다음 "# " 제목 직전까지 */
export function splitUsage(text: string): { before: string; section: string | null; after: string } {
  const lines = text.split(/(?<=\n)/)
  const start = lines.findIndex(line => line.trimEnd() === USAGE_HEADING || line.trimEnd() === '# Usage')
  if (start < 0) return { before: text, section: null, after: '' }
  let end = lines.findIndex((line, i) => i > start && /^# /.test(line))
  if (end < 0) end = lines.length
  return { before: lines.slice(0, start).join(''), section: lines.slice(start, end).join(''), after: lines.slice(end).join('') }
}

/** 묶음 본문(제목 줄 빼고, 앞뒤 빈 줄 정리) */
export function usageBody(text: string): string {
  const { section } = splitUsage(text)
  return section === null ? '' : section.split(/\r?\n/).slice(1).join('\n').trim()
}

/** 묶음을 body로 바꾼다(없으면 끝에 붙이고, body가 비면 묶음을 뺀다). 줄바꿈 방식은 원래 파일을 따른다 */
function usageHeading(section: string | null): string {
  return section?.split(/\r?\n/, 1)[0] ?? (i18n.language === 'ko' ? USAGE_HEADING : '# Usage')
}

export function withUsage(text: string, body: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const { before, section, after } = splitUsage(text)
  const block = body.trim() ? `${usageHeading(section)}${eol}${eol}${body.trim().split(/\r?\n/).join(eol)}${eol}${after ? eol : ''}` : ''
  if (section !== null) return before + block + after
  if (!block) return text
  return `${text}${text && !text.endsWith('\n') ? eol : ''}${text ? eol : ''}${block}`
}

/** 비교용: 묶음을 뺀 나머지(같은 파일 안의 묶음끼리 겹침으로 잡지 않게) */
export function withoutUsage(text: string): string {
  const { before, after } = splitUsage(text)
  return before + after
}

export function readDefaultUsage(): string {
  const DEFAULT_FILE = i18n.language === 'ko' ? 'usage-section.default.md' : 'usage-section.default.en.md'
  const resources = (process as { resourcesPath?: string }).resourcesPath
  const candidates = [...(resources ? [path.join(resources, DEFAULT_FILE)] : []), path.resolve(__dirname, '../../resources', DEFAULT_FILE), path.resolve(__dirname, '../../../resources', DEFAULT_FILE)]
  const file = candidates.find(candidate => existsSync(candidate))
  if (!file) throw new Error(t('ai:usageMissing'))
  return readFileSync(file, 'utf8').trim()
}

/** 전역 규칙 파일에 검토한 고치기(묶음 밖 줄)와 새 사용량 묶음을 함께 넣는다 */
export function applyUsage(text: string, edits: Pick<RuleEdit, 'existing' | 'replacement'>[], body: string): string {
  const { before, section, after } = splitUsage(text)
  if (section === null) return withUsage(applyEdits(text, edits), body)
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  // 묶음 자리에 제목 줄만 남겨 위치를 지킨 채 바깥 줄만 고친다
  return withUsage(applyEdits(`${before}${usageHeading(section)}${eol}${after}`, edits), body)
}
