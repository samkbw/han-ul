// 입력창 '/' 명령 고르기 창의 순수 로직: 언제 열지, 무엇을 보일지, 고르면 무엇을 할지.
import { t } from '../../shared/i18n'
import type { CommandSource, SlashCommand } from '../../shared/ipc-types'

export const SOURCE_LABEL: Record<CommandSource, string> = {
  get 'claude-agent'() { return t('menu:claudeAgent') }, get 'claude-command'() { return t('menu:claudeCommand') },
  get 'codex-skill'() { return t('menu:codexSkill') }, get 'codex-command'() { return t('menu:codexCommand') }, get hanul() { return t('common:appName') }
}

/** 입력이 '/'로 시작하고 아직 띄어쓰기·줄바꿈이 없으면 '/' 뒤 글자, 아니면 null(창을 닫음) */
export function paletteQuery(text: string): string | null {
  if (!text.startsWith('/')) return null
  const rest = text.slice(1)
  return /\s/.test(rest) ? null : rest
}

/** 검색해도 제공자가 준 순서를 유지한다. */
export function filterCommands(list: SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase()
  if (!q) return list
  // 이름이 같은 것 → 이름이 그 글자로 시작 → 이름에 포함 → 설명에만 포함 순서(설명에만 걸린 것이 앞에 오지 않게)
  const rank = (c: SlashCommand) => { const n = c.name.toLowerCase().replace(/^[$/]/, ''); return n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : (c.description ?? '').toLowerCase().includes(q) ? 3 : -1 }
  return list.map((c, i) => ({ c, i, r: rank(c) })).filter(x => x.r >= 0).sort((a, b) => a.r - b.r || a.i - b.i).map(x => x.c)
}

/** 한울 화면 동작: /resume = 대화 목록 창. 공식 명령 목록에 같은 이름이 있으면 넣지 않는다(공식 것이 먼저) */
export const RESUME = 'resume'
export function withHanulActions(list: SlashCommand[]): SlashCommand[] {
  if (list.some(c => c.name.toLowerCase() === RESUME)) return list
  return [...list, { name: RESUME, source: 'hanul', description: t('menu:resumeChat') }]
}
/** 입력이 한울 동작 하나뿐이면 그 이름(보내지 않고 화면에서 처리) */
export function hanulAction(text: string, list: SlashCommand[] | null): string | null {
  const name = text.trim().replace(/^\//, '').toLowerCase()
  if (!text.trim().startsWith('/') || name !== RESUME) return null
  return list && list.some(c => c.name.toLowerCase() === RESUME && c.source !== 'hanul') ? null : RESUME
}

export function pickCommand(command: SlashCommand): { kind: 'insert'; text: string } | { kind: 'action'; name: string } {
  if (command.source === 'hanul') return { kind: 'action', name: command.name }
  return { kind: 'insert', text: command.insert ?? `/${command.name} ` }
}

/** 위·아래 화살표: 끝에서 반대쪽으로 돈다 */
export const moveIndex = (index: number, delta: number, length: number): number => length ? (index + delta + length) % length : 0

export function opensMcpSettings(text: string, provider?: string): boolean {
  return (provider === 'claude' || provider === 'codex') && text.trim().toLowerCase() === '/mcp'
}

export function agentMentionQuery(text: string): string | null {
  return /(?:^|\s)@([^\s@]*)$/.exec(text)?.[1] ?? null
}

export function agentCommands(agents: { name: string; description: string }[]): SlashCommand[] {
  return agents.map(agent => ({ ...agent, source: 'claude-agent', insert: '@"' + agent.name + ' (agent)" ' }))
}

export function insertAgentMention(input: string, mention: string): string {
  return input.replace(/@[^\s@]*$/, mention)
}

export function withOutputStyles(list: SlashCommand[], styles?: string[]): SlashCommand[] {
  const commands = list.filter(command => command.name !== 'output-style')
  return styles?.length ? [...commands, { name: 'output-style', source: 'hanul', title: 'Output styles', description: 'Change response formatting style' }] : commands
}

export function outputStyleCommands(styles: string[]): SlashCommand[] {
  return styles.map(name => ({ name, source: 'hanul' }))
}

export function opensPluginsSettings(input: string, provider?: string): boolean { return (provider === 'claude' || provider === 'codex') && /^\/plugins?\s*$/.test(input.trim()) }
