import { pathToFileURL } from 'node:url'
import { realFsp } from '../fs/realFs'

const SAMPLE_BYTES = 8000

async function hasTextPrefix(file: string): Promise<boolean> {
  const handle = await realFsp.open(file, 'r')
  try {
    // 한 바이트를 더 읽어 표본 끝에서 잘린 UTF-8 문자와 파일 끝을 구분한다.
    const bytes = Buffer.alloc(SAMPLE_BYTES + 1)
    let total = 0
    while (total < bytes.length) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total)
      if (bytesRead === 0) break
      total += bytesRead
    }
    const prefix = bytes.subarray(0, Math.min(total, SAMPLE_BYTES))
    if (prefix.includes(0)) return false
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(prefix, { stream: total > SAMPLE_BYTES })
      return true
    } catch {
      return false
    }
  } finally {
    await handle.close()
  }
}

export async function browserFile(file: string, mimeOf: (url: string) => Promise<string>) {
  const url = pathToFileURL(file).href
  const mime = await mimeOf(url)
  return { url, mime: /^(video|audio)\//.test(mime) && await hasTextPrefix(file) ? 'text/plain' : mime }
}
