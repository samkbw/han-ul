export interface PluginPane { id: string; plugin: string; title: string; backgroundColor?: string; rows?: number; columns?: number; closeOnEscape?: boolean; holdToasts?: boolean }
export interface ModSnapshot { available: boolean; panes: PluginPane[]; shownId: string | null; statuses: Record<string, string>; toasts: { id: string; plugin: string; text: string; expires: number }[]; revision: number; focusedId?: string | null; focusRequestedId?: string | null; focus?: { component: string; instanceId: string; plugin: string; key: string }; scroll?: { component: string; instanceId: string; offset: number; followEnd?: boolean }; startupHooks?: number; promptHooks?: number }
export interface InstalledPlugin { id: string; version?: string; enabled: boolean; projectEnabled?: boolean; scope: string; installPath?: string; projectPath?: string }
export interface PluginMarketplace { name: string; source: string; repo?: string; url?: string; path?: string }
export interface AvailablePlugin { name: string; pluginId: string; description?: string; marketplaceName: string }
export interface PluginsScreen { installed: InstalledPlugin[]; available: AvailablePlugin[]; marketplaces: PluginMarketplace[]; errors: string[]; scopes: string[]; actions: string[]; keepDataSupported?: boolean; installApprovalSupported?: boolean }
export interface PluginAction { action: 'install' | 'uninstall' | 'update' | 'enable' | 'disable' | 'marketplace-add' | 'marketplace-remove' | 'marketplace-update'; target: string; scope?: string; keepData?: boolean; acceptCommand?: string }
export interface InstallApproval { pluginId: string; command: string; sha256: string; archiveUrl?: string }
/** Claude mod 상태가 바뀌었을 때 본체가 화면에 보내는 알림(값: 세션 번호) */
export const CLAUDE_MODS_CHANGED = 'claude-mods-changed'
export const INSTALL_APPROVAL_PREFIX = 'Claude plugin install approval: '
export function readInstallApproval(message: string): InstallApproval | undefined {
  if (!message.startsWith(INSTALL_APPROVAL_PREFIX)) return
  try {
    const value = JSON.parse(message.slice(INSTALL_APPROVAL_PREFIX.length))
    if (typeof value?.pluginId === 'string' && typeof value.command === 'string' &&
        typeof value.sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.sha256) &&
        (value.archiveUrl === undefined || typeof value.archiveUrl === 'string')) return value
  } catch { /* Ordinary CLI errors are shown as received. */ }
}
export type ModAction = { action: 'detach' } | { action: 'scroll'; component: string; instanceId: string; offset: number; by: number; bodyRows: number; contentRows: number } | { action: 'element-focus'; component: string; instanceId: string; isHeld: boolean; element: { plugin: string; key: string } | null } | { action: 'show' | 'close' | 'focus'; id: string | null } | { action: 'press' | 'input' | 'select'; plugin: string; handle: number; key?: string; href?: string; value?: string; kind?: 'change' | 'submit'; component?: string; instanceId?: string }
export interface ModRender { component: 'Pane' | 'AbovePrompt'; instanceId: string; props: Record<string, unknown>; viewport: { columns: number; rows: number; isFullscreen: boolean } }
