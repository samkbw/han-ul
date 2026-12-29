import type { Api, FsChangeEvent } from '../../../shared/ipc-types'

export const FILE_PREVIEW_ID = 'workspace-preview'
/** 잠근 Preview(VS Code의 Preview 잠금처럼 그 파일에 고정된 탭) ID 앞머리 */
export const LOCKED_PREVIEW_PREFIX = 'preview-locked:'
export const isLockedPreview = (id: string) => id.startsWith(LOCKED_PREVIEW_PREFIX)
export type PreviewFormat = 'markdown' | 'web' | 'mermaid'
export type CodePreview = { format: 'mermaid' | 'html'; source: string }
export type FilePreviewState = { format: PreviewFormat; sourceId?: string } | (CodePreview & { sourceId?: never })

export function closedPreviewFence(markdown: string, start: number, end: number, source: string): boolean {
  const lines = markdown.slice(start, end).split(/\r\n?|\n/)
  const opening = /^[ \t]*(`{3,}|~{3,})/.exec(lines[0])?.[1]
  const closing = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/.exec(lines.at(-1) ?? '')?.[1]
  // The AST excludes the closing line from the code value, even inside lists and quotes.
  const bodyLines = source ? source.replace(/\n$/, '').split('\n').length : 0
  const emptyLine = !source && lines.length === 3 && /^[ \t>]*$/.test(lines[1])
  return !!opening && !!closing && closing[0] === opening[0] && closing.length >= opening.length &&
    (lines.length === bodyLines + 2 || emptyLine)
}

export function previewTabTitle(id: string, title: string) {
  return id === FILE_PREVIEW_ID ? title.replace(/^미리보기(?= · |$)/, 'Preview') : title
}

export function editorPreviewFormat(file: string): PreviewFormat | undefined {
  if (/\.(?:md|markdown|mdown|mkd)$/i.test(file)) return 'markdown'
  if (/\.html?$/i.test(file)) return 'web'
  if (/\.(?:mmd|mermaid)$/i.test(file)) return 'mermaid'
}

export async function resolveDiffPreview(invoke: Api['invoke'], projectId: string, path: string) {
  const format = editorPreviewFormat(path)
  if (!format || !projectId) return
  const file = await invoke('fs.resolve', projectId, path)
  if (!file.outside) return { path: file.relPath, format }
}

function normalized(file: string) {
  const path = file.replaceAll('\\', '/')
  return typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent) ? path.toLowerCase() : path
}

export function previewFileEvent(projectId: string, path: string, event: FsChangeEvent): boolean {
  return event.projectId === projectId && (!event.gitIgnored || samePreviewPath(event.relPath, path)) && ['add', 'change', 'unlink'].includes(event.kind)
}

export function samePreviewPath(a: string, b: string) { return normalized(a) === normalized(b) }

export function relativeResource(document: string, reference: string): string | undefined {
  if (!reference || /^(?:[a-z][\w+.-]*:|[/\\#])/i.test(reference)) return
  let resource: string
  try { resource = decodeURIComponent(reference.split(/[?#]/, 1)[0]) } catch { return }
  if (!resource || /[:\\\0]/.test(resource)) return
  const parts = document.split('/').slice(0, -1)
  for (const part of resource.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return
      parts.pop()
    } else parts.push(part)
  }
  return parts.join('/') || undefined
}

export function sameResourceFolder(a: string, b: string) {
  return samePreviewPath(a.slice(0, a.lastIndexOf('/') + 1), b.slice(0, b.lastIndexOf('/') + 1))
}
