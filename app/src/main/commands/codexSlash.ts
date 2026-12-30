import { t } from '../../shared/i18n'
import type { SlashCommand } from '../../shared/ipc-types'

/** 문구는 언어가 정해진 뒤 읽을 때마다 가져온다 */
export const codexClientCommands: SlashCommand[] = [
  { name: 'review', source: 'codex-command', get title() { return t('main:review') }, get description() { return t('main:reviewDescription') }, get argumentHint() { return t('main:reviewHint') } },
  { name: 'compact', source: 'codex-command', get title() { return t('main:compact') }, get description() { return t('main:compactDescription') } },
  { name: 'mcp', source: 'codex-command', title: 'MCP', get description() { return t('main:mcpDescription') } },
  { name: 'fork', source: 'codex-command', get title() { return t('ai:fork') }, get description() { return t('main:forkDescription') } }
]

export function codexCommandAvailable(method: string, methods?: string[]): boolean {
  return methods?.includes(method) !== false
}

export function codexSlash(text: string): { name: string; method: string; args: string } | undefined {
  const match = /^\/(review|compact|mcp|fork)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return
  return { name: match[1], args: (match[2] ?? '').trim(), method: { review: 'review/start', compact: 'thread/compact/start', mcp: 'mcpServerStatus/list', fork: 'thread/fork' }[match[1]]! }
}
