import { t } from '../../../shared/i18n'
import { FOLLOW_DIFF_KEY } from '../follow/changes'
import type { Tab } from './types'

/** 탭 키는 저장된 탭과 이어지는 고정 값이라, 마우스를 올렸을 때 보이는 글자만 지금 언어로 만든다. */
export function tabTooltip({ kind, key }: Pick<Tab, 'kind' | 'key'>): string {
  if (kind !== 'diff' && kind !== 'activity') return key
  if (key === FOLLOW_DIFF_KEY) return t('workspace:followTabHint')
  const [, prefix, target] = /^(AI 작업|작업 파일):(.*)$/s.exec(key) ?? []
  if (prefix) return prefix === 'AI 작업' ? t('workspace:aiTaskTabHint', { path: target }) : t('workspace:taskFileTabHint', { path: target })
  const [, path, side] = /^(.*) \((스테이징됨|작업 트리)\)$/s.exec(key) ?? []
  if (side) return side === '스테이징됨' ? t('workspace:stagedTabHint', { path }) : t('workspace:worktreeTabHint', { path })
  return key
}
