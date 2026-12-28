import type { ToolTitles } from '../../shared/ipc-types'

/** 공식 mcpServerStatus/list의 도구 정의에서 받은 제목. 앱을 끄면 사라지고 다음 MCP 호출 때 다시 읽는다 */
const known = new Map<string, Map<string, ToolTitles>>()
const toolKey = (server: string, tool: string) => JSON.stringify([server, tool])

export const codexToolTitles = (accountId: string, server?: string, tool?: string): ToolTitles | undefined =>
  server && tool ? known.get(accountId)?.get(toolKey(server, tool)) : undefined

export async function readCodexToolTitles(call: (method: string, params: unknown) => Promise<any>, accountId: string, threadId: string): Promise<number> {
  const titles = new Map<string, ToolTitles>()
  let cursor: string | undefined
  do {
    const page = await call('mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly', ...(cursor ? { cursor } : {}) })
    for (const server of page?.data ?? []) for (const [name, tool] of Object.entries<any>(server?.tools ?? {})) {
      const text = (key: keyof ToolTitles, value: unknown) => typeof value === 'string' && value.trim() ? { [key]: value } : {}
      const found: ToolTitles = { ...text('title', tool?.title), ...text('invoking', tool?._meta?.['openai/toolInvocation/invoking']), ...text('invoked', tool?._meta?.['openai/toolInvocation/invoked']) }
      if (Object.keys(found).length) titles.set(toolKey(server.name, tool?.name ?? name), found)
    }
    cursor = typeof page?.nextCursor === 'string' ? page.nextCursor : undefined
  } while (cursor)
  known.set(accountId, titles)
  return titles.size
}
