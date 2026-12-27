import { t } from '../../../shared/i18n'

const labels = {
  get taskStart() { return t('workspace:sinceTaskStart') }, get previous() { return t('workspace:sincePrevious') },
  get git() { return t('workspace:sinceGit') }, get headIndex() { return t('main:headIndex') },
  get headWorktree() { return t('main:headWorktree') }, get indexWorktree() { return t('main:indexWorktree') }
}
// 이전 버전은 고정 탭 상태에 한국어 글자를 저장했다.
const saved: Record<string, keyof typeof labels> = {
  '작업 시작 전 ↔ 지금': 'taskStart', '직전 내용 ↔ 지금': 'previous', 'Git 기준 ↔ 지금 (작업 시작 전 상태 없음)': 'git',
  'HEAD ↔ 스테이징본': 'headIndex', 'HEAD ↔ 작업 파일': 'headWorktree', '스테이징본 ↔ 작업 파일': 'indexWorktree'
}

export function comparisonLabel(label: string): string {
  const id = Object.hasOwn(saved, label) ? saved[label] : label
  return Object.hasOwn(labels, id) ? labels[id as keyof typeof labels] : label
}
