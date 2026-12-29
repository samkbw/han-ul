import { t } from '../../shared/i18n'
import { fileURLToPath } from 'node:url'
import { targetUrl } from '../../shared/browserUrl'
export { browserUrl, normalizeUrl, matchingFileUrl } from '../../shared/browserUrl'
export function protocolOf(input: string): string {
  try { return new URL(input).protocol } catch { return 'invalid' }
}
export function openUrlRoute(external: boolean, advanced: boolean, window: boolean): 'external' | 'workspace' {
  return external || !advanced || !window ? 'external' : 'workspace'
}
/** 외부 브라우저로 넘길 수 있는 주소(http·https)만 통과시킨다. */
export function webUrl(url: unknown): string {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error(t('main:webOnly'))
  return url
}
/** 공식 데스크톱 앱 딥 링크만 통과시킨다(웹 주소 검사 webUrl과 따로). */
export function appUrl(url: unknown, schemes: readonly string[]): string {
  if (typeof url !== 'string') throw new Error(t('main:invalidAppLink'))
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase()
  if (!scheme || !schemes.includes(scheme)) throw new Error(t('main:appLinkBlocked'))
  return url
}

/**
 * 바깥(기본 프로그램)으로 열기: Electron 문서대로 웹 주소는 shell.openExternal, 내 PC 파일은 shell.openPath.
 * file: 주소를 openExternal에 넘기면 한글 등이 인코딩된 경로를 Windows가 찾지 못한다(0x2, 2026-12-08 확인).
 */
export async function openOutside(input: string, shell: { openExternal: (url: string) => Promise<void>; openPath: (path: string) => Promise<string> }): Promise<void> {
  const url = targetUrl(input)
  if (new URL(url).protocol !== 'file:') return shell.openExternal(url)
  const error = await shell.openPath(fileURLToPath(url))
  if (error) throw new Error(error)
}
