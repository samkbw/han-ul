export interface RemoteControlState { status: 'disconnected' | 'connecting' | 'connected' | 'error'; sessionUrl?: string; connectUrl?: string; error?: string; serverName?: string; pairing?: { code: string; expiresAt: number; claimed?: boolean } }
export type CodexRemoteSettings = RemoteControlState & { available: boolean }
export function remoteControlOffered(available: boolean | undefined, state: RemoteControlState): boolean { return available !== false || state.status !== 'disconnected' }
export function remoteControlAutoEnable(info: Record<string, unknown>): boolean { return info.remote_control_available !== false && info.remote_control_auto_enable === true && (info.remote_control_auto_on_by_default === false || info.ide_rc_auto_enable_gate === true) }
