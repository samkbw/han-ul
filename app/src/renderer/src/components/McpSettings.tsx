import { t } from '../../../shared/i18n'
import { McpPanel } from './McpPanel'
export function mcpStatusLabel(status: string): string {
  return ({ connected: t('settings:connected'), failed: t('settings:connectionFailed'), 'needs-auth': t('settings:authRequired'), pending: t('settings:connecting'), disabled: t('settings:notUsed'), connecting: t('settings:connecting'), ready: t('settings:connected'), notStarted: t('settings:notStarted'), starting: t('settings:connecting'), authenticationRequired: t('settings:authRequired'), cancelled: t('settings:connectionCancelled') } as Record<string, string>)[status] ?? status
}
export function McpSettings({ projectId, provider, onPlugins }: { projectId?: string; provider?: 'claude' | 'codex'; onPlugins: () => void }) {
 return <McpPanel projectId={projectId} provider={provider} manageServers={false} onPlugins={onPlugins} />
}
