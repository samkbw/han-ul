import { t } from '../../shared/i18n'
import path from 'node:path'
import { PathEscapeError, resolveFile } from '../projects/paths'

export const PREVIEW_SCHEME = 'hanul-preview'
export const PREVIEW_PARTITION = 'hanul-preview'

export function previewPath(root: string, url: URL) {
  const requested = decodeURIComponent(url.pathname.slice(1))
  if (!requested || requested.startsWith('/') || /[\\:\0]/.test(requested) ||
      requested.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error(t('main:previewPath'))
  }
  const resolved = resolveFile(root, requested)
  if (resolved.outside) throw new PathEscapeError(resolved.absolutePath)
  return { file: resolved.absolutePath, requested, realPath: resolved.relPath }
}

export function samePreviewFolder(file: string, resource: string) {
  const normalize = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
  return normalize(path.posix.dirname(file)) === normalize(path.posix.dirname(resource))
}
