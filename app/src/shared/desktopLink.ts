import type { Provider } from './ipc-types'

/**
 * 공식 데스크톱 앱 딥 링크(문서에 있는 것만).
 * - Codex: learn.chatgpt.com/docs/reference/commands — `codex://threads/new?path=<absolute-path>` (새 로컬 대화를 그 폴더에서)
 * - Claude: 데스크톱 앱 Code 탭을 로컬 폴더로 여는 공식 링크가 없음(claude://code/new는 SSH만) → 버튼 숨김
 */
const DESKTOP_LINKS: Partial<Record<Provider, { scheme: string; name: string; build: (folder: string) => string }>> = {
  codex: { scheme: 'codex', name: 'Codex', build: folder => `codex://threads/new?path=${encodeURIComponent(folder)}` },
}
export const DESKTOP_SCHEMES = Object.values(DESKTOP_LINKS).map(l => l!.scheme)
export function hasDesktopLink(provider: Provider | null | undefined): boolean { return !!provider && !!DESKTOP_LINKS[provider] }
export function desktopLink(provider: Provider, folder: string): { url: string; scheme: string; name: string } | null {
  const l = DESKTOP_LINKS[provider]
  return l ? { url: l.build(folder), scheme: l.scheme, name: l.name } : null
}
