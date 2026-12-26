export interface CodexPlugin { id: string; name: string; enabled: boolean; installed: boolean; marketplaceName: string; marketplacePath?: string | null; description?: string; version?: string | null; installPolicy: string; availability?: string }
export interface CodexSkill { name: string; path: string; description: string; enabled: boolean; scope: string }
export interface CodexHook { key: string; eventName: string; enabled: boolean; command?: string; handlerType: string; sourcePath: string; trustStatus: string; statusMessage?: string | null }
export interface CodexPluginsScreen { installed: CodexPlugin[]; available: CodexPlugin[]; marketplaces: { name: string; path?: string | null }[]; skills: CodexSkill[]; hooks: CodexHook[]; methods: string[]; errors: string[]; mutationError?: string }
export type CodexPluginAction = { method: 'plugin/read' | 'plugin/install'; plugin: CodexPlugin } | { method: 'plugin/uninstall'; pluginId: string } | { method: 'marketplace/add'; source: string } | { method: 'marketplace/remove' | 'marketplace/upgrade'; marketplaceName: string } | { method: 'skills/config/write'; path: string; enabled: boolean }
export const CODEX_PLUGINS_CHANGED = 'codex-plugins-changed'

export interface CodexPluginsChanged { accountId: string; cwd: string; projectId?: string }
export function matchesCodexPluginsProject(event: CodexPluginsChanged, accountId: string, projectId?: string): boolean {
  return event.accountId === accountId && event.projectId === projectId
}
export class CodexPluginsRequests {
  private sequence = 0
  private alive = true
  activate() { this.alive = true }
  cancel() { this.alive = false; this.sequence++ }
  begin() {
    const sequence = ++this.sequence
    return () => this.alive && sequence === this.sequence
  }
}
