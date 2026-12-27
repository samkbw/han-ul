// 업데이트 확인·다운로드 오류를 화면용 문구로 바꾼다. 원문은 로그에만 남긴다.
import { t } from '../shared/i18n'
export function updateErrorText(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown }
  if (code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') return t('update:notPublished')
  if (/net::ERR_|\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b/.test(`${String(code)} ${String(message)}`)) {
    return t('update:connectionError')
  }
  return t('update:downloadError')
}
