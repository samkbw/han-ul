import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { Message } from '../../shared/ipc-types'
import { sentImageType } from '../../shared/sentFiles'
import { MAX_IMAGE_BYTES } from '../attachments'
import { logOp } from '../log'

export async function readAttachmentImage(userData: string, directories: string[], message: Pick<Message, 'role' | 'attachments'>, file: string): Promise<string | undefined> {
  if (message.role !== 'user' || !message.attachments?.some(item => item.path === file && item.kind === 'image')) return
  const mime = sentImageType(file)
  if (!mime || mime === 'image/svg+xml' || !path.isAbsolute(file)) return
  const base = path.resolve(userData, 'attachments')
  const absolute = path.resolve(file)
  const directory = path.dirname(absolute)
  if (path.dirname(directory) !== base || !directories.includes(path.basename(directory))) return
  if (process.platform === 'win32' && !/^[a-z]:[\\/][^:]*$/i.test(absolute)) return

  return logOp('attachments', 'read sent image', async () => {
    const canonicalData = await realpath(userData)
    const relative = path.relative(base, absolute)
    const expected = path.join(canonicalData, 'attachments', relative)
    for (const entry of [base, directory, absolute]) {
      if ((await lstat(entry)).isSymbolicLink()) return
    }
    if (await realpath(absolute) !== expected) return
    const before = await lstat(expected)
    if (!before.isFile() || !before.size || before.size > MAX_IMAGE_BYTES) return
    const handle = await open(expected, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || !stat.size || stat.size > MAX_IMAGE_BYTES) return
      if (await realpath(absolute) !== expected) return
      const buffer = Buffer.alloc(stat.size)
      const { bytesRead } = await handle.read(buffer)
      if (bytesRead) return `data:${mime};base64,${buffer.subarray(0, bytesRead).toString('base64')}`
    } finally {
      await handle.close()
    }
  })
}
