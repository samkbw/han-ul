import type { Bookmark, BookmarkChange } from '../../shared/ipc-types'
import { bookmarkNameLimit, bookmarkUrl } from '../../shared/bookmark'
import { t } from '../../shared/i18n'

function invalid(): never { throw new Error(t('workspace:bookmarkError')) }

function cleanName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > bookmarkNameLimit || /[\x00-\x1f\x7f]/.test(value)) invalid()
  return value.trim()
}

export class Bookmarks {
  private pending = new Map<string, symbol>()
  constructor(private store: { read(): string | undefined; save(value: string): void }, private icons?: {
    fetch(source: unknown): Promise<string>
    changed(items: Bookmark[]): void
    failed(reason: string): void
  }) {}

  private async loadIcon(url: string, source: unknown): Promise<void> {
    const icons = this.icons
    if (!icons) return
    const token = Symbol()
    this.pending.set(url, token)
    try {
      const icon = await icons.fetch(source)
      if (this.pending.get(url) !== token) return
      const items = this.list()
      const item = items.find(entry => entry.url === url)
      if (!item) return
      item.icon = icon
      this.store.save(JSON.stringify(items))
      icons.changed(items)
    } catch (error) {
      const reason = error instanceof Error ? error.message : ''
      icons.failed(/^(missing|invalid URL|fetch failed|read failed|too large|invalid image|HTTP \d{3})$/.test(reason) ? reason : 'icon failed')
    } finally {
      if (this.pending.get(url) === token) this.pending.delete(url)
    }
  }

  list(): Bookmark[] {
    const items: Bookmark[] = JSON.parse(this.store.read() ?? '[]')
    if (!Array.isArray(items) || items.length > 500) invalid()
    return items.map(item => ({
      url: bookmarkUrl(item.url) ?? invalid(), name: cleanName(item.name), icon: item.icon?.startsWith('data:image/') ? item.icon : undefined
    }))
  }

  change(change: BookmarkChange): Bookmark[] {
    const url = bookmarkUrl(change?.url) ?? invalid()
    const items = this.list()
    const index = items.findIndex(item => item.url === url)
    if (change.action === 'add') {
      const name = cleanName(change.name)
      if (index >= 0) return items
      if (items.length >= 500) invalid()
      items.push({ url, name })
    } else {
      if (index < 0) invalid()
      switch (change.action) {
        case 'remove': items.splice(index, 1); break
        case 'rename': items[index].name = cleanName(change.name); break
        case 'move': {
          const target = bookmarkUrl(change.target) ?? invalid()
          const to = items.findIndex(item => item.url === target)
          if (to < 0) invalid()
          items.splice(to, 0, ...items.splice(index, 1))
          break
        }
        default: invalid()
      }
    }
    this.store.save(JSON.stringify(items))
    if (change.action === 'remove') this.pending.delete(url)
    if (change.action === 'add') void this.loadIcon(url, change.icon)
    return items
  }
}
