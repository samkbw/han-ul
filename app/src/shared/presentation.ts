import type { PermissionRequest } from '../main/adapters/types'

export function permissionKind(request: PermissionRequest): string {
  if (request.kind === 'command') return '명령 실행'
  if (request.kind === 'mcp') return '외부 도구(MCP) 사용'
  if (request.kind === 'file') {
    if (request.fileAction) return request.fileAction === 'create' ? '파일 만들기' : '파일 고치기'
    const raw = request.raw as any
    return /Write/.test(request.tool) || Object.values(raw?.changes ?? {}).some((v: any) => v?.kind?.type === 'add' || v?.type === 'add') ? '파일 만들기' : '파일 고치기'
  }
  return '기타'
}
export function formatSize(bytes: number): string {
  const index = bytes >= 1024 ** 3 ? 3 : bytes >= 1024 ** 2 ? 2 : 1
  return `${(bytes / 1024 ** index).toLocaleString('ko-KR', { maximumFractionDigits: 1 })} ${['', 'KB', 'MB', 'GB'][index]}`
}
export function localLinkPath(value: string): string {
  let decoded = value
  try { decoded = decodeURIComponent(value) } catch { /* Keep literal percent characters in file paths. */ }
  // Markdown file destinations can spell a Windows drive path as /C:/...
  return decoded.replace(/^\/(?=[a-z]:[\\/])/i, '')
}
export function markdownFileLinks(text: string): string {
  // CommonMark treats backslash before punctuation in a Windows path as an escape.
  return text.split(/(`{3,}[^\n]*\n[\s\S]*?(?:\n`{3,}|$)|~{3,}[^\n]*\n[\s\S]*?(?:\n~{3,}|$)|`+[^`\n]*`+)/g).map((part, index) => index % 2 ? part : part
    .replace(/<((?:[a-z]:\\|\\\\)[^>\r\n]*)>/gi, (_match, file) => '<' + file.replaceAll('\\', '/') + '>')
    .replace(/(\]\()([a-z]:\\[^\s)]+)(\))/gi, (_match, before, file, after) => before + file.replaceAll('\\', '/') + after)).join('')
}
export function classifyLink(value: string): 'web' | 'local' | 'blocked' {
  value = localLinkPath(value)
  if (/^https?:\/\//i.test(value)) return 'web'
  if (/^(?:[a-z]:[\\/]|[\\/]{1,2})/i.test(value)) return 'local'
  if (!value || value.startsWith('#') || /^[a-z][a-z\d+.-]*:/i.test(value)) return 'blocked'
  return 'local'
}

export function contextLabel(provider: import('./ipc-types').Provider, context: import('./ipc-types').ContextUsage) {
  const usage = 100 * context.usedTokens / context.maxTokens
  const percent = Math.round(provider === 'codex' ? Math.max(0, Math.min(usage, 100)) : usage)
  return provider === 'codex' ? {
    label: `${percent}% 사용`,
    title: `사용 ${Math.round(context.usedTokens / 1000)}k / 최대 ${Math.round(context.maxTokens / 1000)}k 토큰 · ${100 - percent}% 남음`
  } : { label: `컨텍스트 ${percent}%`, title: `${context.usedTokens.toLocaleString()} / ${context.maxTokens.toLocaleString()} 토큰` }
}
