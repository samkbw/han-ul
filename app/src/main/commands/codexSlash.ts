import type { SlashCommand } from '../../shared/ipc-types'

export const codexClientCommands: SlashCommand[] = [
  { name: 'review', source: 'codex-command', title: '코드 검토', description: '서브에이전트로 변경 사항 검토', argumentHint: '[검토 지침]' },
  { name: 'compact', source: 'codex-command', title: '압축', description: '이 대화의 컨텍스트 압축' },
  { name: 'mcp', source: 'codex-command', title: 'MCP', description: 'MCP 서버 관리' },
  { name: 'fork', source: 'codex-command', title: '대화 분기', description: '현재 작업 공간에서 이 대화 분기' }
]

export function codexSlash(text: string): { name: string; method: string; args: string } | undefined {
  const match = /^\/(review|compact|mcp|fork)(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return
  return { name: match[1], args: (match[2] ?? '').trim(), method: { review: 'review/start', compact: 'thread/compact/start', mcp: 'mcpServerStatus/list', fork: 'thread/fork' }[match[1]]! }
}
