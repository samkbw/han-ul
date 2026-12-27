import { t } from '../../../shared/i18n'
import { gitDiffLabel, type GitDiffRequest } from '../../../shared/ipc-types'
import { baseName } from '../api'
import { previewTabTitle } from '../preview/files'
import type { Tab } from './types'

/** 저장된 제목은 저장할 때의 언어로 남으므로 한울이 붙인 글자는 지금 언어로 다시 만든다. */
export function tabTitle(tab: Tab): string {
  if (tab.kind === 'browser' && tab.key.startsWith('new:')) return t('workspace:newTab')
  const request = tab.kind === 'diff' ? tab.state as Partial<GitDiffRequest> | undefined : undefined
  if (request?.repo && request.path) return `${baseName(request.path)} · ${gitDiffLabel(request as GitDiffRequest)}`
  return previewTabTitle(tab.id, tab.title)
}
