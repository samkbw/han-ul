export interface ClaudeFileMention {
  path: string
  name: string
  type: 'file' | 'directory'
}

interface MentionRange {
  query: string
  start: number
  end: number
}

export function claudeMentionAt(input: string, cursor: number): MentionRange | undefined {
  for (const match of input.matchAll(/(?:^|\s)@(?:"[^"\r\n]*"?|[^\s"]*)/g)) {
    const start = match.index + match[0].indexOf('@')
    const end = match.index + match[0].length
    if (cursor <= start || cursor > end) continue
    const query = input.slice(start + 1, end).replace(/^"|"$/g, '')
    return { query, start, end }
  }
}

export function formatClaudeFileMention(path: string): string | undefined {
  if (!path || /["#]|(?:^|\s)@|@terminal:|@browser(?=[:\s]|$)|^\s|\s$/.test(path) ||
    path === '~' || path.startsWith('~/') || path.endsWith(' (agent)')) return
  const bare = !/[\s:]/.test(path) && !path.startsWith('agent-') && path !== 'browser' &&
    /[A-Za-z0-9_]$/.test(path.replace(/\/+$/, ''))
  return bare ? '@' + path : '@"' + path + '"'
}

export function replaceClaudeMention(input: string, range: MentionRange, token: string, browse = false) {
  const suffix = input.slice(range.end)
  const text = input.slice(0, range.start) + token + (suffix.startsWith(' ') ? '' : ' ') + suffix
  const cursor = range.start + token.length + (browse ? (token.endsWith('"') ? -1 : 0) : 1)
  return { text, cursor }
}
