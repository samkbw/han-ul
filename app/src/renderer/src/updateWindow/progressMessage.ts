import { t } from '../../../shared/i18n'

export function progressMessage(view: string | null): string {
  return t(view === 'starting' ? 'update:starting' : 'update:preparing')
}
