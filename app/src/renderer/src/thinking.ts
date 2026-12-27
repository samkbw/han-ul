import { t } from '../../shared/i18n'
// AI가 보내 준 생각 내용에서 가장 최근 제목이나 문장을 고른다.

export const HANUL_PHRASES = ['chat:thinkingChoosing', 'chat:thinkingClues', 'chat:thinkingWords', 'chat:thinkingSteps', 'chat:thinkingWeaving'] as const
export const PHRASE_MS = 2600
export const phraseAt = (index: number): string => t(HANUL_PHRASES[((index % HANUL_PHRASES.length) + HANUL_PHRASES.length) % HANUL_PHRASES.length])

const LINE_MAX = 120
const clip = (text: string): string => text.length > LINE_MAX ? `${text.slice(0, LINE_MAX - 1)}…` : text

/**
 * 생각 제목(**굵은 글**·# 제목, Codex 생각 요약)이 있으면 가장 최근 제목, 없으면(Claude 생각) 마지막 덩어리의 마지막 문장.
 * 아직 쓰는 중인 마지막 문장이 짧으면 앞 문장을 보인다(깜빡이지 않게).
 */
export function thinkingLine(stream: string | undefined | null): string {
  const text = (stream ?? '').trim()
  if (!text) return ''
  const sections = text.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean)
  const last = sections[sections.length - 1] ?? ''
  const titles = [...text.matchAll(/^\s*(?:\*\*(.+?)\*\*|#{1,6}\s+(.+))\s*$/gm)].map(m => (m[1] ?? m[2]).trim()).filter(Boolean)
  const lastTitle = titles[titles.length - 1]
  if (lastTitle) return clip(lastTitle)
  const body = last.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#+\s+/gm, '').replace(/\s+/g, ' ').trim()
  const sentences = body.match(/[^.!?。…]+[.!?。…]+|[^.!?。…]+$/g)?.map(s => s.trim()).filter(Boolean) ?? [body]
  const tail = sentences[sentences.length - 1] ?? ''
  const pick = tail.length < 12 && sentences.length > 1 ? sentences[sentences.length - 2] : tail
  return clip(pick || lastTitle || body)
}
