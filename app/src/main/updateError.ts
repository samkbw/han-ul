// 업데이트 확인·다운로드 오류를 화면용 문구로 바꾼다. 원문은 로그에만 남긴다.
export function updateErrorText(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown }
  if (code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') return '새 버전의 설치 파일이 아직 올라오지 않았습니다. 잠시 뒤 다시 확인해 주세요.'
  if (/net::ERR_|\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b/.test(`${String(code)} ${String(message)}`)) {
    return '업데이트 서버에 연결하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요.'
  }
  return '업데이트를 확인하거나 받지 못했습니다. 잠시 뒤 다시 시도해 주세요. 자세한 내용은 도움말의 로그 폴더에서 볼 수 있습니다.'
}
