import { t } from '../../../shared/i18n'
import type { Addon } from '@shared/addons'
import type { Provider } from '@shared/ipc-types'
import { AddonsPanel } from '../addons/AddonsPanel'
import { SchedulePanel } from './SchedulePanel'
import './schedule.css'

export type MiniToolPanel = 'schedule' | 'addons' | null

export function ScheduleTools({ panel, onPanel, onAddonInput, onOpenAddon, provider, projectId, accountId,
  sidebar, mini = false, visible = true }: {
  panel: MiniToolPanel; onPanel?: (panel: MiniToolPanel) => void
  onAddonInput: (message: string, make?: boolean) => void; onOpenAddon?: (addon: Addon) => void; provider?: Provider; projectId?: string | null; accountId?: string
  sidebar?: boolean; mini?: boolean; visible?: boolean
}) {
  const open = visible && panel === 'schedule'
  return <div className={sidebar ? 'sidebar-schedule' : 'mini-schedule'}>
    {!sidebar && <div className="schedule-tools">
      <button className="small" aria-expanded={panel === 'addons'} onClick={() => onPanel?.(panel === 'addons' ? null : 'addons')}>{t('common:addons')}</button>
      <button className="small" aria-expanded={open} onClick={() => onPanel?.(open ? null : 'schedule')}>{t('schedule:schedule')}</button>
    </div>}
    {panel === 'addons' && <AddonsPanel onInput={onAddonInput} onOpenPage={onOpenAddon} provider={provider} projectId={projectId} accountId={accountId}
      preserveSkillSpacing={sidebar} onClose={!sidebar && onPanel ? () => onPanel(null) : undefined} />}
    {open && <SchedulePanel mini={mini || !sidebar} onClose={!sidebar && onPanel ? () => onPanel(null) : undefined} />}
  </div>
}

export { ScheduleTools as MiniSchedule }
