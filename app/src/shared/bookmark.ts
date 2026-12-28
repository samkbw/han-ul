export const bookmarkNameLimit = 120

export function bookmarkUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096 || !/^https?:\/\/[^/\\\s]/i.test(value)) return
  try {
    const url = new URL(value)
    url.username = url.password = ''
    if (url.href.length <= 4096) return url.href
  } catch { return }
}

