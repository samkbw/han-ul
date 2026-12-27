// 브라우저 탭 주소 규칙. 메인(창 열기·검사)과 화면(<webview> 주소창)이 같이 쓴다.
import { t } from './i18n'
export function normalizeUrl(input: string): string {
  const value = input.trim()
  return /^(?:localhost|[\w-]+(?:\.[\w-]+)+|\[[0-9a-f:]+\])(?::\d+)?(?:[/?#]|$)/i.test(value) || /^[\w-]+:\d+(?:[/?#]|$)/.test(value) ? `http://${value}` : value
}
export function browserUrl(input: string): string {
  if (typeof input !== 'string') throw new Error(t('main:addressRequired'))
  const value = input.trim()
  const local = /^[a-z]:[/\\]/i.test(value) ? value.replaceAll('\\', '/') : undefined
  const url = new URL(local ? `file:///${local.slice(0, 3)}${local.slice(3).split('/').map(encodeURIComponent).join('/')}` : normalizeUrl(value))
  if (!['http:', 'https:', 'file:'].includes(url.protocol)) throw new Error(t('main:unsupportedUrl'))
  return url.href
}
export function matchingFileUrl(a: string, b: string): boolean {
  try { const x = new URL(a), y = new URL(b); x.hash = ''; y.hash = ''; x.search = ''; y.search = ''; return x.protocol === 'file:' && y.protocol === 'file:' && x.href === y.href } catch { return false }
}
