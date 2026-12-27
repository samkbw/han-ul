import { t } from './i18n'
import { formatNumber } from './i18n/format'
import type { PermissionRequest } from '../main/adapters/types'

export function permissionKind(request: PermissionRequest): string {
  if (request.kind === 'command') return t('main:runCommand')
  if (request.kind === 'mcp') return t('main:useMcp')
  if (request.kind === 'file') {
    if (request.fileAction) return request.fileAction === 'create' ? t('main:createFile') : t('main:editFile')
    const raw = request.raw as any
    return /Write/.test(request.tool) || Object.values(raw?.changes ?? {}).some((v: any) => v?.kind?.type === 'add' || v?.type === 'add') ? t('main:createFile') : t('main:editFile')
  }
  return t('main:other')
}
export function formatSize(bytes: number): string {
  const index = bytes >= 1024 ** 3 ? 3 : bytes >= 1024 ** 2 ? 2 : 1
  return `${formatNumber(bytes / 1024 ** index, { maximumFractionDigits: 1 })} ${['', 'KB', 'MB', 'GB'][index]}`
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
    label: t('main:used', { percent }),
    title: t('main:usage', { used: Math.round(context.usedTokens / 1000), max: Math.round(context.maxTokens / 1000), remaining: 100 - percent })
  } : { label: t('main:context', { percent }), title: t('main:tokens', { used: formatNumber(context.usedTokens), max: formatNumber(context.maxTokens) }) }
}
