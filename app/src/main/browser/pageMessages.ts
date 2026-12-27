// 브라우저 탭마다 지금 페이지의 오류·경고를 모아 둔다(AI가 '오류' 보기로 읽는다).
import type { WebContents } from 'electron'

export type PageMessage = { level: 'warning' | 'error'; text: string }
const MAX_MESSAGES = 30, MAX_LENGTH = 500

export class PageMessages {
  private readonly byGuest = new Map<number, PageMessage[]>()
  of(id: number): readonly PageMessage[] { return this.byGuest.get(id) ?? [] }
  watch(guest: WebContents): void {
    const { id } = guest
    const add = (level: PageMessage['level'], text: string) => {
      const list = this.byGuest.get(id) ?? []
      list.push({ level, text: text.slice(0, MAX_LENGTH) })
      this.byGuest.set(id, list.slice(-MAX_MESSAGES))
    }
    guest.on('did-navigate', (_e, _url, status) => {
      this.byGuest.delete(id)
      if (status >= 400) add('error', `Page returned HTTP ${status}`)
    })
    guest.on('console-message', ({ level, message, sourceId, lineNumber }) => {
      if (level === 'warning' || level === 'error') add(level, `${message}${sourceId ? ` (${sourceId.slice(0, 200)}:${lineNumber})` : ''}`)
    })
    guest.on('did-fail-load', (_e, code, description) => { if (code !== -3) add('error', `Failed to load: ${description}`) })
    guest.once('destroyed', () => this.byGuest.delete(id))
  }
}
