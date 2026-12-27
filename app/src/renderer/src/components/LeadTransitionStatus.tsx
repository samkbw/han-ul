import { t } from '../../../shared/i18n'
import type { LeadTransition } from '@shared/ipc-types'
import { formatElapsed } from '../progress'
import { providerLabel } from '../team'
import { useWorkerClock } from './WorkerTabs'
import './activeChatProgress.css'

const leadTransitionRoute = ({ from, to }: LeadTransition) => `${providerLabel(from)} → ${providerLabel(to)}`

export function LeadTransitionLabel({ transition }: { transition: LeadTransition }) {
  return <span className="worker-view-transition muted small">{t('chat:switchingLabel', { route: leadTransitionRoute(transition) })}</span>
}

export function LeadTransitionStatus({ transition }: { transition: LeadTransition }) {
  const now = useWorkerClock(true)
  return <div className="active-chat-progress" role="status">
    <span className="spinner" aria-hidden="true" /> {t('chat:switchingRoute', { route: leadTransitionRoute(transition) })}
    <span className="muted" aria-live="off"> · {formatElapsed(Math.max(0, now - transition.startedAt))}</span>
  </div>
}
