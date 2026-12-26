import type { TranscriptActivity } from '../../shared/ipc-types'

type ToolInput = Record<string, unknown>

function fields(input: unknown): ToolInput {
  return input !== null && typeof input === 'object' ? input as ToolInput : {}
}

function value(input: ToolInput, field: string): string {
  return typeof input[field] === 'string' ? input[field] : ''
}

const isSummaryWord = (word: string) =>
  /^(?!-|\/\/)(?!.*(?:^|\/)(?:proc|sys|dev|etc|private)(?:\/|$))(?!.*(?:^|\/)\.(?!\.?(?:\/|$)))[\w./-]{1,64}$/i.test(word) &&
  !/[a-z0-9]{20,}|sk-|ghp_|gho_|xox|AKIA|eyJ|memory|secret|credential|token|passw|api.?key|id_(?:rsa|dsa|ed25519|ecdsa)|_netrc|private.?key|signing.?key|passphrase|cookie|\.(?:pem|key|p12|pfx|jks|ppk|env|keychain)(?:[._-]|$)/i.test(word)
const isBroadPath = /(?:^|\/)\.{1,2}(?:\/|$)|\/\/|^\/$|^\/(?:home|users|root|opt|mnt|media|volumes)(?:\/[^/]*)?\/?$|^\/(?:etc|var|private|tmp|srv|run|usr|boot|library|system)(?:\/|$)|^\/(?:[^/]+\/)*(?:home|users)\/[^/]+\/(?:library|appdata)\.*(?:\/|$)/i
const testCommand = /^(?:(?:npm|pnpm|yarn|bun) (?:run )?test|vitest run|jest|pytest|python3? -m pytest|go test|cargo test)(?: |$)/
const summaryPipe = /^(?:(?:head|tail)(?: -n \d+| -\d+)?|wc -l|sort(?: -[nr]+)?|uniq(?: -c)?)$/

function summarizeShellStep(step: string): string | undefined {
  const command = step.replace(/ 2>(?:\/dev\/null|&1)$/, '')
  if (/^(?:echo(?: [\w./:=-]+)*|pwd)$/.test(command)) return ''
  const directory = /^cd (\S+)$/.exec(command)?.[1]
  if (directory) return isSummaryWord(directory) && !isBroadPath.test(directory) ? '' : undefined
  const testPrefix = testCommand.exec(command)?.[0]
  if (testPrefix) {
    const args = command.slice(testPrefix.length).split(' ')
    return args.every(arg => {
      if (['', '--', '-q', '-v', '-x'].includes(arg)) return true
      const target = arg.replace(/\/\.\.\.$/, '')
      return isSummaryWord(target) && !target.startsWith('/') && !target.includes('..')
    }) ? 'Run tests' : undefined
  }
  const [program, ...args] = command.split(/ +/)
  let paths: string[]
  switch (program) {
    case 'cat': case 'head': case 'tail':
      paths = []
      for (let index = 0; index < args.length; index++) {
        const arg = args[index]
        if (arg === '-n') {
          if (program !== 'cat' && !/^-?\d+$/.test(args[++index] ?? '')) return
        } else if (!/^-\d+$/.test(arg)) paths.push(arg)
      }
      break
    case 'wc':
      paths = args.filter(arg => !/^-[lcw]+$/.test(arg))
      break
    case 'sed':
      if (args[0] !== '-n' || !/^\d+(?:,(?:\d+|\$))?p$/.test(args[1] ?? '')) return
      paths = args.slice(2)
      break
    case 'ls':
      paths = args.filter(arg => !/^-[adlhtrS1]+$/.test(arg))
      if (!paths.length) return 'List files'
      return paths.length === 1 && isSummaryWord(paths[0]) ? 'List ' + paths[0] : undefined
    case 'grep': case 'rg': {
      const options = program === 'grep' ? /^-[nilHwscrEF]+$/ : /^-[nilHwsc]+$/
      paths = []
      for (let index = 0; index < args.length; index++) {
        const arg = args[index]
        if (options.test(arg) || /^--(?:include|exclude)=\*\.(?:py|ts|tsx|js|jsx|go|rb|rs|java|c|h|cpp|md|json|ya?ml|toml|txt|css|html)$/.test(arg)) continue
        if (/^-[ABCm]\d*$/.test(arg)) {
          if (!/\d$/.test(arg) && !/^\d+$/.test(args[++index] ?? '')) return
        } else if (arg.startsWith('-')) return
        else paths.push(arg)
      }
      if (!paths.length || paths.length > 2 || !paths.every(isSummaryWord)) return
      const [pattern, path] = paths
      if (path && (program === 'rg' || args.some(arg => /^-[^-]*[rR]/.test(arg))) && isBroadPath.test(path)) return
      return 'Search for ' + pattern + (path ? ' in ' + path : '')
    }
    default: {
      if (/^git status(?: -s| -sb| --short)?$/.test(command)) return 'Check for changes'
      if (/^git log(?: --oneline| -\d+| --stat)*$/.test(command)) return 'Read the commit history'
      const diff = /^git diff(?: --stat| --cached| --staged| --name-only)*(?: (\S+))?$/.exec(command)
      if (diff && (!diff[1] || isSummaryWord(diff[1]))) return 'Read the diff'
      return
    }
  }
  return paths.length === 1 && isSummaryWord(paths[0]) ? 'Read ' + paths[0] : undefined
}

// The extension only summarizes recognized, simple commands in the row header.
function bashSummary(command: string): string {
  if (command.length > 2000 || /[^ -~]|[\x60$\\()'"<{}]/.test(command) || command.includes('||')) return ''
  const summaries = new Set<string>()
  for (const step of command.trim().split(/ *(?:;|&&) */)) {
    const [first, ...pipes] = step.split(/ *\| */)
    if (/[>&]/.test(step.replace(/ 2>(?:\/dev\/null|&1)(?= |$)/g, '')) || !pipes.every(pipe => summaryPipe.test(pipe))) return ''
    const summary = summarizeShellStep(first)
    if (summary === undefined) return ''
    if (summary) summaries.add(summary)
  }
  const [first = '', next, ...rest] = summaries
  if (!next) return first
  const second = next[0].toLowerCase() + next.slice(1)
  return rest.length ? first + ', ' + second + ', and ' + rest.length + ' more' : first + ' and ' + second
}

const pattern = (input: ToolInput) => value(input, 'pattern') ? 'pattern: "' + value(input, 'pattern') + '"' : ''
const coalescedReads = (input: ToolInput): unknown[] => Array.isArray(input.fileReads) ? input.fileReads : []
const toolDetails = new Map<string, (input: ToolInput) => string>([
  ['Read', input => value(input, 'file_path')],
  ['Edit', input => value(input, 'file_path')],
  ['Write', input => value(input, 'file_path')],
  ['Grep', input => {
    const scope = [['path', 'in '], ['glob', 'glob: '], ['type', 'type: ']]
      .flatMap(([field, label]) => value(input, field) ? [label + value(input, field)] : [])
    const query = value(input, 'pattern')
    return (query ? '"' + query + '"' : '') + (scope.length ? ' (' + scope.join(', ') + ')' : '')
  }],
  ['Glob', pattern],
  ['Search', pattern],
  ['ReadCoalesced', input => coalescedReads(input).map(read => value(fields(read), 'file_path')).filter(Boolean).join(', ')],
  ['Bash', input => value(input, 'description') || bashSummary(value(input, 'command'))],
  ['Agent', input => value(input, 'description')],
  ['WebFetch', input => value(input, 'url')],
  ['WebSearch', input => value(input, 'query')],
  ['Skill', input => value(input, 'skill').replace(/^\//, '')]
])
const explorationTools = new Set(['Read', 'Grep', 'Glob', 'Search', 'ReadCoalesced'])

/** 서브에이전트에 맡긴 일의 이름(공식 description). 없으면 도구 이름 */
export const claudeAgentTitle = ({ name, input }: TranscriptActivity): string => toolDetails.get('Agent')?.(fields(input)) || name
export function claudeToolLabel({ name, input }: TranscriptActivity): string {
  const detail = toolDetails.get(name)?.(fields(input))
  if (!detail) return name
  if (name === 'Skill') return detail + ' skill'
  if (name === 'Agent') return 'Agent: ' + detail
  if (name === 'WebFetch') return 'Web Fetch ' + detail
  if (name === 'WebSearch') return 'Web Search ' + detail
  return (name === 'ReadCoalesced' ? 'Read' : name) + ' ' + detail
}

export function claudeExplorationCount({ name, status, input }: TranscriptActivity): number {
  if (status === 'failed') return 0
  if (name === 'ReadCoalesced') return coalescedReads(fields(input)).length || 1
  return explorationTools.has(name) || (name.startsWith('mcp__') && /read|get|list|search|fetch/i.test(name)) ? 1 : 0
}

/** 공식 확장처럼 줄마다 점으로 상태를 보이고, 실패는 "Failed", 결과 없이 끝난 도구는 "Stopped"로 적는다 */
export type ClaudeToolState = 'progress' | 'success' | 'failure' | 'stopped'
export function claudeToolState(status: string | undefined, running: boolean): ClaudeToolState {
  if (status === 'failed') return 'failure'
  // 턴이 끝나도 도는 백그라운드 서브에이전트(본체가 정한다)
  if (status === 'running') return 'progress'
  if (status === 'interrupted') return 'stopped'
  if (status === 'inProgress') return running ? 'progress' : 'stopped'
  return 'success'
}
