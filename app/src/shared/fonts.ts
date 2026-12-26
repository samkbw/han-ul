// 글꼴 설정: 화면 글꼴·코드 글꼴, 채팅 글자 크기, 코드 글자 크기(편집기·터미널).
// 전체 크기는 확대/축소(display.ts)가 맡는다. 비어 있으면 기본값(Pretendard·Consolas·13px)을 쓴다.
export interface FontSettings {
  /** 화면 글꼴 이름(PC에 설치된 글꼴). 비우면 기본값 */
  ui?: string
  /** 코드 글꼴 이름(편집기·터미널·코드 조각). 비우면 기본값 */
  mono?: string
  /** 채팅 글자 크기(px). 비우면 기본값 */
  chatSize?: number
  /** 코드 글자 크기(px, 편집기·터미널). 비우면 기본값 */
  codeSize?: number
}

export const FONT_SIZE_MIN = 10
export const FONT_SIZE_MAX = 24
export const FONT_SIZE_DEFAULT = 13
export const FONTS_SETTING_KEY = 'fonts'
export const DEFAULT_MONO = "'Cascadia Mono', Consolas, 'D2Coding', 'Malgun Gothic', monospace"

const cleanName = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined
  const name = value.trim().replace(/["\\;{}]/g, '')
  return name && name.length <= 200 ? name : undefined
}
const cleanSize = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const size = Math.round(value)
  return size === FONT_SIZE_DEFAULT ? undefined : Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, size))
}

/** 저장·전달된 값을 정리한다. 이상한 값은 버리고 기본값으로 둔다 */
export function normalizeFonts(value: unknown): FontSettings {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const out: FontSettings = {}
  const ui = cleanName(raw.ui)
  const mono = cleanName(raw.mono)
  const chatSize = cleanSize(raw.chatSize)
  const codeSize = cleanSize(raw.codeSize)
  if (ui) out.ui = ui
  if (mono) out.mono = mono
  if (chatSize) out.chatSize = chatSize
  if (codeSize) out.codeSize = codeSize
  return out
}

/** 편집기·터미널에 넘길 코드 글꼴(이름 목록)과 크기 */
export const codeFont = (fonts: FontSettings): { family: string; size: number } =>
  ({ family: fonts.mono ? `"${fonts.mono}", ${DEFAULT_MONO}` : DEFAULT_MONO, size: fonts.codeSize ?? FONT_SIZE_DEFAULT })

/** <html>에 넣을 CSS 변수. 값이 없으면 null(지워서 styles.css 기본값으로) */
export function fontCssVars(fonts: FontSettings): Record<'--font' | '--mono' | '--chat-font-size' | '--code-font-size', string | null> {
  return {
    '--font': fonts.ui ? `"${fonts.ui}", 'Pretendard', 'Malgun Gothic', sans-serif` : null,
    '--mono': fonts.mono ? `"${fonts.mono}", Consolas, monospace` : null,
    '--chat-font-size': fonts.chatSize ? `${fonts.chatSize}px` : null,
    '--code-font-size': fonts.codeSize ? `${fonts.codeSize}px` : null,
  }
}
