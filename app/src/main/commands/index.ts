// '/' 목록은 제공자의 공식 응답만 사용한다. 계정·프로젝트별로 기억한다.
import path from 'node:path'
import type { SlashCommand } from '../../shared/ipc-types'

export function claudeCommands(init: { commands?: unknown }): SlashCommand[] {
  if (!Array.isArray(init.commands)) return []
  return init.commands.filter(c => typeof c?.name === 'string').map(c => ({
    name: c.name, source: 'claude-command', description: c.description,
    argumentHint: c.argumentHint, insert: `/${c.name} `
  }))
}

/** Codex 공식 입력 표기: https://developers.openai.com/codex/app-server#skills */
export function codexCommands(response: { data?: { skills?: any[] }[] }): SlashCommand[] {
  return (response?.data ?? []).flatMap(entry => (entry.skills ?? [])
    .filter(skill => typeof skill?.name === 'string' && skill.enabled === true)
    .map(skill => ({ name: skill.name, source: 'codex-skill' as const,
      description: skill.description, insert: `$${skill.name} ` })))
}

export class CommandCache {
  private lists = new Map<string, SlashCommand[]>()
  private key = (accountId: string, cwd: string) => `${accountId}|${path.resolve(cwd).toLowerCase()}`
  put(accountId: string, cwd: string, list: SlashCommand[]): void { this.lists.set(this.key(accountId, cwd), list) }
  get(accountId: string, cwd: string): SlashCommand[] | undefined { return this.lists.get(this.key(accountId, cwd)) }
  forget(accountId: string): void { for (const k of [...this.lists.keys()]) if (k.startsWith(`${accountId}|`)) this.lists.delete(k) }
}
