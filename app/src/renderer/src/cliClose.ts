// CLI에서 한울 채팅으로 돌아갈 때 CLI를 끄는 판단(순수 함수).
// 답 상태는 CLI 공식 훅으로만 안다(cli.state). 모르면 끄기 선택을 보인다.
export type CliState = 'busy' | 'idle' | 'unknown'
export type ReturnAction = 'close-now' | 'ask'
export function returnAction(state: CliState): ReturnAction { return state === 'idle' ? 'close-now' : 'ask' }
/** "답이 끝나면 끄기"는 답이 끝났음을 알 수 있을 때(busy)만 보인다 */
export function canWaitForAnswer(state: CliState): boolean { return state === 'busy' }
