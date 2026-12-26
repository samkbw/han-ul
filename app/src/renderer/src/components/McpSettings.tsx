import { McpPanel } from './McpPanel'
export function mcpStatusLabel(status: string): string {
  return ({ connected: '연결됨', failed: '연결 실패', 'needs-auth': '인증 필요', pending: '연결 중', disabled: '사용 안 함', connecting: '연결 중', ready: '연결됨', notStarted: '시작 전', starting: '연결 중', authenticationRequired: '인증 필요', cancelled: '연결 취소' } as Record<string, string>)[status] ?? status
}
export function McpSettings({ projectId, provider }: { projectId?: string; provider?: 'claude' | 'codex' }) {
 return <McpPanel projectId={projectId} provider={provider} manageServers={false} />
}
