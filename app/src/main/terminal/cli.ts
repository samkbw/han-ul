// CLI 화면: 리드 AI의 원래 프로그램(claude / codex)을 터미널로 띄우는 실행 옵션.
// 한울 팀 도구는 대화 AI와 같은 방식으로 붙인다(Claude: 플러그인 폴더, Codex: -c mcp_servers…).
import type { McpServerConfig, Provider } from '../adapters/types'
import { claudeMcpArgs, codexMcpArgs } from '../adapters/mcpArgs'
import { resolveCli } from '../spawnThreads/resolve'
import { terminalEnv } from './shell'

export function resolveInteractiveCli(provider: Provider, args: string[], env: NodeJS.ProcessEnv, resolve = resolveCli): ReturnType<typeof resolveCli> {
  const launch = resolve(provider, args, env, false)
  // Electron is a GUI executable: its Node mode does not attach to the pseudoconsole.
  // npm's JavaScript shims use node, which inherits the PTY console normally.
  return launch.env.ELECTRON_RUN_AS_NODE === '1'
    ? resolve('node', launch.args, terminalEnv(launch.env), false)
    : launch
}

const codexEvents = ['UserPromptSubmit', 'Stop', 'Interrupt'] as const

export interface CliLaunch { provider: Provider; resumeId?: string; servers?: McpServerConfig[]; pluginBase: string; instructionsFile?: string; settingsFile?: string; codexHooks?: boolean }

export function cliArgs({ provider, resumeId, servers, pluginBase, instructionsFile, settingsFile, codexHooks }: CliLaunch): string[] {
  if (provider === 'claude') return [
    ...claudeMcpArgs(servers, pluginBase),
    ...(instructionsFile ? ['--append-system-prompt-file', instructionsFile] : []),
    ...(settingsFile ? ['--settings', settingsFile] : []),
    ...(resumeId ? ['--resume', resumeId] : [])
  ]
  return [...codexMcpArgs(servers), ...(codexHooks ? codexHookArgs() : []), ...(resumeId ? ['resume', resumeId] : [])]
}

// Keep the commands stable across sessions so Codex can reuse the user's /hooks review.
// Codex runs command hooks through the session shell (codex-rs core build_hooks_config → Shell::derive_exec_args):
// on Windows that is always PowerShell (`pwsh`, else Windows PowerShell 5.1) with `-NoProfile -Command`, and it
// uses `commandWindows` there. So Windows posts the event from PowerShell itself (no extra process start) and
// other platforms run the bundled script under Electron-as-Node. Hooks run async so PowerShell's cold start
// (≈4 s measured) never delays a turn; Interrupt timeout is capped at 3 s by Codex. Codex writes the hook input as
// UTF-8 while PowerShell's console input uses the OEM code page, so stdin is read as UTF-8 bytes.
const codexHookWindows = "$i = (New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.UTF8Encoding]::new($false))).ReadToEnd() | ConvertFrom-Json; Invoke-RestMethod -Method Post -Uri $env:HANUL_CODEX_HOOK_URL -ContentType 'application/json' -Body (@{ hook_event_name = $i.hook_event_name; turn_id = $i.turn_id; session_id = $i.session_id } | ConvertTo-Json -Compress) -TimeoutSec 5 | Out-Null"
const codexHookUnix = 'ELECTRON_RUN_AS_NODE=1 "$HANUL_CODEX_HOOK_EXE" "$HANUL_CODEX_HOOK_SCRIPT"'
function codexHookArgs(): string[] {
  return codexEvents.flatMap(event => [
    '-c', `hooks.${event}=[{hooks=[{type="command",command=${JSON.stringify(codexHookUnix)},commandWindows=${JSON.stringify(codexHookWindows)},timeout=${event === 'Interrupt' ? 3 : 30},async=true}]}]`
  ])
}

/** 답 상태 알림: Claude Code 공식 훅(http)을 한울이 띄운 CLI에만 --settings 파일로 붙인다(사용자 설정 파일은 건드리지 않음).
 * Stop·StopFailure → 쉬는 중, UserPromptSubmit → 답하는 중. */
export function claudeHookSettings(url: string): Record<string, unknown> {
  const http = [{ hooks: [{ type: 'http', url, timeout: 5 }] }]
  return { hooks: { UserPromptSubmit: http, Stop: http, StopFailure: http } }
}
export type CliState = 'busy' | 'idle' | 'unknown'
export function hookState(event: unknown, provider: Provider = 'claude'): CliState | undefined {
  if (event === 'UserPromptSubmit') return 'busy'
  if (event === 'Stop' || event === (provider === 'codex' ? 'Interrupt' : 'StopFailure')) return 'idle'
  return undefined
}
