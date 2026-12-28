import { ActivityRun } from '../addons/RunResult'
import type { AddonRunEvent } from '@shared/ipc-types'
import { t } from '../../../shared/i18n'
import { createElement, type ReactNode } from 'react'
import { fileModelId, type Tab, type TabKind } from './types'
import { BrowserIcon } from './browserIcons'
import { BrowserTab } from './BrowserTab'
import { DiffTab } from './DiffTab'
import { AddonTab } from '../addons/AddonTab'
import { EditorArea, type EditorAreaTabs } from '../components/EditorArea'
import type { PreviewFormat } from '../preview/files'
import { FilePreview } from '../preview/FilePreview'
export type TabContext = { files: EditorAreaTabs; projectId: string; focused: boolean; onUserEdit?: () => void; onViewState: (viewId: string, capture: (() => void) | undefined) => void; openFile: (path: string) => void; openBrowser: (url: string) => void; updateBrowser: (id: string, url?: string, title?: string, sourceUrl?: string) => void;
  onViewChanged: () => void; diffPreviewPath?: string; previewDiff: (path: string, format: PreviewFormat) => void }
export type TabKindDef = { kind: TabKind; label: string; render(tab: Tab, ctx: TabContext): ReactNode; icon?: ReactNode; canOpen?(key: string): boolean }
const registry = new Map<TabKind, TabKindDef>()
export function registerTabKind(def: TabKindDef): void { registry.set(def.kind, def) }
export function getTabKind(kind: TabKind): TabKindDef | undefined { return registry.get(kind) }
registerTabKind({ kind: 'file', get label() { return t('workspace:editor') }, render: (tab, ctx) =>
  createElement(EditorArea, { t: ctx.files, tabId: fileModelId(tab), viewId: tab.id, hideTabs: true, focusActive: ctx.focused,
    onViewState: ctx.onViewState, onViewChanged: ctx.onViewChanged, onUserEdit: ctx.onUserEdit }) })

registerTabKind({ kind: 'preview', label: 'Preview', render: (tab, ctx) => {
  const server = tab.state as { sourceUrl?: string } | undefined
  if (server?.sourceUrl) return createElement(BrowserTab, {
    key: server.sourceUrl, tab, onUpdate: (url?: string, title?: string) => ctx.updateBrowser(tab.id, url, title)
  })
  return createElement(FilePreview, { key: `${ctx.projectId}:${tab.key}`, tab, projectId: ctx.projectId, onFile: ctx.openFile })
} })

registerTabKind({ kind: 'browser', get label() { return t('workspace:browser') }, icon: createElement(BrowserIcon, { name: 'globe' }), render: (tab, ctx) => createElement(BrowserTab, {
  key: tab.id, tab, onOpen: ctx.openBrowser,
  onUpdate: (url?: string, title?: string) => ctx.updateBrowser(tab.id, url, title)
}) })

registerTabKind({ kind: 'diff', label: 'Diff', render: (tab, ctx) => createElement(DiffTab, {
  key: tab.id, tab, projectId: ctx.projectId, previewPath: ctx.diffPreviewPath, onPreview: ctx.previewDiff, onOpenFile: ctx.openFile
}) })

registerTabKind({ kind: 'addon', get label() { return t('common:addons') }, render: tab => createElement(AddonTab, { key: tab.key, id: tab.key }) })

registerTabKind({ kind: 'activity', get label() { return t('workspace:aiTask') }, render: (tab, ctx) => {
  const item = tab.state as { run?: AddonRunEvent; view?: 'preview' | 'browser' | 'addon'; image?: string; sourceUrl?: string } | undefined
  if (item?.view === 'addon' && item.run) return createElement(ActivityRun, { key: item.run.runId, run: item.run })
  if (item?.view === 'browser') {
    if (item.image) return createElement('img', { src: item.image, alt: tab.title, className: 'activity-browser-frame' })
    return createElement(BrowserTab, {
      key: item.sourceUrl, tab: { ...tab, state: { ...item, url: item.sourceUrl ?? tab.key } },
      onUpdate: (url?: string, title?: string) => ctx.updateBrowser(tab.id, url, title, item.sourceUrl ?? tab.key)
    })
  }
  return getTabKind(item?.view ?? 'diff')?.render(tab, ctx)
} })

export function getTabKinds(): TabKindDef[] { return [...registry.values()] }
