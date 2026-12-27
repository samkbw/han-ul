// PC에 설치된 글꼴 이름 목록: Chromium Local Font Access(queryLocalFonts). 한울이 목록을 따로 두지 않는다.
import { t } from '../../../shared/i18n'
import { compareText } from '../../../shared/i18n/format'
interface LocalFontData { family: string }
type QueryLocalFonts = () => Promise<LocalFontData[]>

/** 글꼴 패밀리 이름(중복 없이, 가나다순) */
export async function loadLocalFontFamilies(): Promise<string[]> {
  const started = performance.now()
  const query = (globalThis as unknown as { queryLocalFonts?: QueryLocalFonts }).queryLocalFonts
  if (!query) throw new Error(t('settings:fontsUnavailable'))
  try {
    const families = uniqueFamilies(await query())
    console.info(`[글꼴] 설치된 글꼴 ${families.length}개 읽음 ${Math.round(performance.now() - started)}ms`)
    return families
  } catch (e) {
    console.error(`[글꼴] 설치된 글꼴 읽기 오류 ${Math.round(performance.now() - started)}ms: ${e instanceof Error ? e.message : String(e)}`)
    throw e
  }
}

export function uniqueFamilies(fonts: LocalFontData[]): string[] {
  return [...new Set(fonts.map(font => font.family).filter(Boolean))].sort(compareText)
}
