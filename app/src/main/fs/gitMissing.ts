import { t } from '../../shared/i18n'
import { log } from '../log'

/** git 실행 파일이 없을 때(spawn git ENOENT) 알기 쉬운 안내로 바꾼다 */
export function gitMissing(error: unknown): unknown {
  if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') return error
  log.warn('git', 'git 실행 파일을 찾지 못함(ENOENT)')
  return new Error(t('main:gitMissing'))
}
