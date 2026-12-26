import { log } from '../log'

export const GIT_MISSING_MESSAGE = 'Git이 설치되어 있지 않아 Git 기능을 쓸 수 없습니다. Git(https://git-scm.com)을 설치한 뒤 한울을 다시 시작해 주세요.'

/** git 실행 파일이 없을 때(spawn git ENOENT) 알기 쉬운 안내로 바꾼다 */
export function gitMissing(error: unknown): unknown {
  if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') return error
  log.warn('git', 'git 실행 파일을 찾지 못함(ENOENT)')
  return new Error(GIT_MISSING_MESSAGE)
}
