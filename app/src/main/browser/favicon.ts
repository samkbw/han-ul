import { bookmarkUrl } from '../../shared/bookmark'

const limit = 64 * 1024
export function imageType(data: Buffer): string | undefined {
  const hex = data.subarray(0, 8).toString('hex')
  if (hex === '89504e470d0a1a0a' && data.length >= 33 && data.toString('latin1', 12, 16) === 'IHDR') return 'png'
  if (hex.startsWith('00000100') && data.length >= 22 && data.readUInt16LE(4) && data.readUInt32LE(18) + data.readUInt32LE(14) <= data.length) return 'x-icon'
  if (hex.startsWith('ffd8ff') && data.length > 10 && data.readUInt16BE(data.length - 2) === 0xffd9) return 'jpeg'
  if (/^GIF8[79]a/.test(data.toString('latin1', 0, 6)) && data.length > 13) return 'gif'
  if (hex.startsWith('52494646') && /^WEBPVP8[ LX]/.test(data.toString('latin1', 8, 16))) return 'webp'
  if (/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*|<!DOCTYPE svg[^>]*>\s*)*<svg(?:\s[^>]*)?(?:\/>|>[\s\S]*<\/svg>)\s*$/.test(data.toString())) return 'svg+xml'
}

export async function fetchIcon(source: unknown, request: (url: string, options: RequestInit) => Promise<Response>): Promise<string> {
  if (typeof source !== 'string' || !source) throw Error('missing')
  const url = /^data:/i.test(source) && source.length <= limit * 3 ? source : bookmarkUrl(source)
  if (!url) throw Error('invalid URL')
  const response = await request(url, { signal: AbortSignal.timeout(8000), credentials: 'omit' }).catch(() => { throw Error('fetch failed') })
  if (!response.ok || !response.body) throw Error('HTTP ' + response.status)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read().catch(() => { throw Error('read failed') })
    if (done) break
    size += value.length
    if (size > limit) {
      void reader.cancel().catch(() => {})
      throw Error('too large')
    }
    chunks.push(value)
  }
  const data = Buffer.concat(chunks)
  const type = imageType(data)
  if (!type) throw Error('invalid image')
  return 'data:image/' + type + ';base64,' + data.toString('base64')
}
