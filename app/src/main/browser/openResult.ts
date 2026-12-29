import { t } from '../../shared/i18n'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PreviewFileTarget, ResultTarget } from '../../shared/ipc-types'
import { realFs } from '../fs/realFs'
import { resolveFile } from '../projects/paths'
import { targetUrl } from '../../shared/browserUrl'
import { browserUrl, webUrl, openUrlRoute } from './url'

type ResultWindow = { id: number }
type ResultPorts<W extends ResultWindow> = {
  windows: W[]
  advanced: (window: W) => boolean
  preview: (window: W, path: string) => Promise<PreviewFileTarget>
  external: (url: string) => Promise<void>
  open: (window: W, target: ResultTarget) => Promise<string>
}
type OpenProjectResult = { opened: false; reason: 'advanced_mode_required' | 'project_window_missing'; message: string }
  | { opened: true; kind: 'external'; url: string }
  | ({ opened: true; projectId: string; windowId: number; tabId: string } & ResultTarget)

export async function openProjectResult<W extends ResultWindow>(name: 'open_url' | 'open_preview', input: unknown, external: boolean, projectId: string | undefined, ports: ResultPorts<W>): Promise<OpenProjectResult> {
  if (typeof input !== 'string' || !input.trim()) throw new Error(t('ai:enterAddress'))
  if (name === 'open_url' && external) {
    const url = webUrl(browserUrl(input))
    await ports.external(url)
    return { opened: true, kind: 'external', url }
  }
  const win = ports.windows.find(window => openUrlRoute(false, ports.advanced(window), true) === 'workspace')
  if (!win || !projectId) return ports.windows.length
    ? { opened: false, reason: 'advanced_mode_required', message: t('ai:advancedMode') }
    : { opened: false, reason: 'project_window_missing', message: t('ai:advancedProject') }

  let target: ResultTarget
  if (name === 'open_preview') target = { kind: 'preview', ...await ports.preview(win, input) }
  else {
    const url = targetUrl(input)
    const file = url.startsWith('file:') ? fileURLToPath(url) : undefined
    target = file ? { kind: 'preview', ...await ports.preview(win, file) } : { kind: 'browser', url }
  }
  const tabId = await ports.open(win, target)
  return { opened: true, ...target, projectId, windowId: win.id, tabId }
}

const markdown = (file: string) => /\.(?:md|markdown|mdown|mkd)$/i.test(file)

export class UnsupportedPreviewError extends Error {
  constructor() { super(t('ai:previewUnsupported')) }
}

export async function preparePreviewFile(root: string, input: string, mimeOf: (file: string) => Promise<string>): Promise<PreviewFileTarget> {
  const file = resolveFile(root, input)
  if (!realFs.statSync(file.absolutePath, { throwIfNoEntry: false })?.isFile()) throw new Error(t('ai:previewMissing'))
  const extension = path.extname(file.absolutePath).toLowerCase()
  const format = markdown(file.absolutePath) ? 'markdown'
    : ['.mmd', '.mermaid'].includes(extension) ? 'mermaid'
    : ['.html', '.htm'].includes(extension) || /^(image\/|video\/|audio\/|application\/pdf$)/.test(await mimeOf(file.absolutePath)) ? 'web'
    : undefined
  if (!format) throw new UnsupportedPreviewError()
  return { format, outside: file.outside, path: file.outside ? file.absolutePath.split(path.sep).join('/') : file.relPath }
}
