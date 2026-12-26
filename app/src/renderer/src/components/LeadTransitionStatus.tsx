import type { LeadTransition } from '@shared/ipc-types'
import { formatElapsed } from '../progress'
import { providerLabel } from '../team'
import { useWorkerClock } from './WorkerTabs'
import './activeChatProgress.css'

const leadTransitionRoute = ({ from, to }: LeadTransition) => `${providerLabel(from)} → ${providerLabel(to)}`

export function LeadTransitionLabel({ transition }: { transition: LeadTransition }) {
  return <span className="worker-view-transition muted small">전환 중 ({leadTransitionRoute(transition)})</span>
}

export function LeadTransitionStatus({ transition }: { transition: LeadTransition }) {
  const now = useWorkerClock(true)
  return <div className="active-chat-progress" role="status">
    <span className="spinner" aria-hidden="true" /> {leadTransitionRoute(transition)} 전환 중
    <span className="muted" aria-live="off"> · {formatElapsed(Math.max(0, now - transition.startedAt))}</span>
  </div>
}
