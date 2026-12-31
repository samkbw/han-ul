import { t } from '../../../shared/i18n'
import { sidebarTabs } from '../components/SidebarIcon'
import type { FollowKind } from '../follow/activityKinds'

export const closeIcon = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg>
export const addIcon = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M8 2.5v11M2.5 8h11" /></svg>
export const hideIcon = <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M2.5 8h11" /></svg>
export const caretIcon = <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>

const activityIconPaths: Record<Exclude<FollowKind, 'addon'>, string> = {
  diff: 'M4 1.5h5l3 3v10H4zM9 1.5v3h3M6 8h4m-4 3h4',
  preview: 'M1.5 2.5h13v11h-13zM1.5 11.5l4-4 3 3 2-2 4 3.5M9.5 5.6a1.1 1.1 0 1 0 2.2 0a1.1 1.1 0 1 0-2.2 0',
  browser: 'M1.5 3h13v10h-13zM1.5 6h13'
}

export function ActivityKindIcon({ kind }: { kind: FollowKind }) {
  return <svg className="activity-kind-icon" width="12" height="12" viewBox={kind === 'addon' ? '0 0 20 20' : '0 0 16 16'} fill="none"
    stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'addon' ? <g className="sidebar-icon">{sidebarTabs.addons.icon}</g> : <path d={activityIconPaths[kind]} />}
  </svg>
}

export function FollowIcon({ enabled }: { enabled: boolean }) {
  return <svg className="workspace-follow-icon" data-enabled={enabled} width="14" height="14" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {enabled ? <>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </> : <path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M6.2 6.2A20 20 0 0 0 2 12s3.6 7 10 7a9.8 9.8 0 0 0 5.8-1.8M10 5.2A10 10 0 0 1 12 5c6.4 0 10 7 10 7a20 20 0 0 1-2.8 3.7" />}
  </svg>
}

export const followStatusTitle = (enabled: boolean) => enabled ? t('workspace:followOn') : t('workspace:followOff')
