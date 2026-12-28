import { splitAddon } from '../../shared/addonMessage'
import type { Message } from '../../shared/ipc-types'
import { t } from '../../shared/i18n'

export function validateProposal(args: Record<string, unknown>) {
  for (const field of ['name','description','usage']) if (typeof args[field] !== 'string' || !args[field].trim()) throw new Error(t('main:addonInvalid', { field }))
}

export function initialRequest(messages: Message[], request: unknown) {
  if (typeof request !== 'string' || !request.trim() || !messages.some(m => m.role === 'user' && splitAddon(m.text).text.includes(request)))
    throw new Error(t('main:addonInvalid', { field: 'request' }))
  return request
}

export function answerHistory(messages: Message[], answerId: string, offset = 0) {
  const end = messages.findIndex(m => m.role === 'lead' && !m.kind && m.id === answerId)
  if (end < 0 || !Number.isSafeInteger(offset) || offset < 0) throw new Error(t('main:addonInvalid', { field: 'answerId / offset' }))
  const items = messages.slice(offset, Math.min(end + 1, offset + 20)).map(({ role, text, activity: a }) =>
    a ? { tool: a.name, input: a.input, status: a.status, exitCode: a.shellFacts?.exitCode,
      result: JSON.stringify(a.output ?? a.toolUseResult ?? text)?.slice(0, 1500) } : { role, text })
  return { items, next: offset + 20 <= end ? offset + 20 : null }
}
