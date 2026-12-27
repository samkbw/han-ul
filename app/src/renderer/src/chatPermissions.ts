import { t } from '../../shared/i18n'
import type { ChatPermissionState } from '../../shared/ipc-types'

const labels: Record<string, string> = {
  get default() { return t('chat:permissionDefault') },
  get acceptEdits() { return t('chat:permissionEdits') },
  get plan() { return t('chat:permissionPlan') },
  get auto() { return t('chat:permissionAuto') },
  get bypassPermissions() { return t('chat:permissionBypass') },
  get dontAsk() { return t('chat:permissionDontAsk') },
  get ''() { return t('chat:permissionCodex') },
  get untrusted() { return t('chat:permissionTrusted') },
  get 'on-request'() { return t('chat:permissionRequest') },
  get never() { return t('chat:permissionNever') },
}

export function chatPermissionOptions(state: ChatPermissionState | undefined): { value: string; label: string }[] {
  return (state?.modes ?? []).map(value => ({ value, label: labels[value] ?? value }))
}
