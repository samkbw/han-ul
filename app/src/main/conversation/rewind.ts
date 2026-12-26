/** 공식 기능이 없다는 답(없는 제어 요청·없는 SDK 함수): 화면에서 숨긴다. 그 밖의 오류는 사용자에게 보인다 */
export function rewindUnsupported(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error)
  return /unsupported control request|unknown (control )?(request|subtype)|not supported|공식 \w+을 지원하지 않습니다/i.test(text)
}
/** 코드 되돌린 뒤 대화에 남기는 알림(VS Code 확장 문구와 같은 뜻) */
export function codeRewindNotice(skippedLinks?: number): string {
  if (!skippedLinks) return '코드를 되돌렸습니다.'
  return `코드를 되돌렸지만 파일 ${skippedLinks}개는 건너뛰었습니다: 추적한 경로가 링크이거나 일반 파일이 아니거나, 체크포인트 뒤 폴더가 바뀌었거나, 샌드박스 명령이 쓸 수 있는 폴더의 링크 뒤에 있거나, 백업을 안전하게 읽을 수 없습니다.`
}
