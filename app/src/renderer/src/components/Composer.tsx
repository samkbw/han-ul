import type { Provider } from '../../../shared/ipc-types'

// Claude's inline slash menu only highlights a name that matches the query.
export function claudeCommandHighlight(query: string, name: string): boolean {
  const separator = /[:_\s-]+/
  const prefix = query.trim().toLowerCase().split(separator).join('')
  const parts = name.toLowerCase().split(separator).filter(Boolean)
  return !!prefix && parts.some((_, index) => parts.slice(index).join('').startsWith(prefix))
}

type CommandKey = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing' | 'repeat'>

export function composerCommandKey(event: CommandKey, provider: Provider | undefined, slash: boolean, query: string,
  hasSelection: boolean, hasFirstMatch: boolean): 'insert' | 'select' | 'consume' | undefined {
  if (event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key !== 'Tab' && event.key !== 'Enter') return

  if (slash && provider === 'claude') {
    if (event.key === 'Tab') return !event.repeat && (hasSelection || !!query && hasFirstMatch) ? 'insert' : 'consume'
    if (!hasSelection) return query ? undefined : 'consume'
  }
  if (hasSelection) return event.repeat ? 'consume' : 'select'
}
