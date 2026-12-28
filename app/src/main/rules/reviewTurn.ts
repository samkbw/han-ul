import type { Account, Adapter } from '../adapters/types'
import { log } from '../log'

/** 규칙 검토 세션은 파일을 바꿀 권한 없이 답변 한 턴만 받는다. */
export async function ruleReviewTurn(adapter: Adapter, account: Account, cwd: string, instructions: string, prompt: string, suggestionOnly = false): Promise<string> {
  const session = await adapter.open({ acc: account, cwd, role: 'worker', reviewOnly: true, suggestionOnly, instructions })
  try {
    session.onPermission(async () => 'deny')
    await session.ready
    let streamed = '', reply = '', completed = ''
    for await (const event of session.send(prompt)) {
      if (suggestionOnly && (event.t === 'tool' || event.t === 'file')) throw new Error('Unexpected tool event')
      if (event.t === 'text') streamed += event.delta
      if (event.t === 'reply' && event.text.trim()) reply = event.text
      if (event.t === 'done') completed = event.text
      if (event.t === 'error') throw new Error(event.message)
    }
    return reply || completed || streamed
  } finally { await session.close().catch(e => log.warn('rules', `rule review close: ${String(e)}`)) }
}
