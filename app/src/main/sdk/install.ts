import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import lock from '../../../package-lock.json'
import { logOp } from '../log'
import { installedSdk, sdkEntry, sdkName, sdkVersion } from './location'

const release = lock.packages[`node_modules/${sdkName}` as const]
const exec = promisify(execFile)

/** npm의 공식 tarball만 받는다. 세션 API는 SDK 본체에서 제공되며 CLI 선택 의존성은 필요 없다. */
export async function installSdk(root: string): Promise<string> {
  return logOp('sdk', `install ${sdkName}@${sdkVersion}`, async () => {
    if (release.version !== sdkVersion || !release.resolved.startsWith('https://registry.npmjs.org/')) throw new Error('SDK package-lock version or registry mismatch')
    await mkdir(root, { recursive: true })
    const staging = await mkdtemp(join(root, '.download-'))
    try {
      const response = await fetch(release.resolved)
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}\n${await response.text()}`)
      const bytes = Buffer.from(await response.arrayBuffer())
      const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`
      if (integrity !== release.integrity) throw new Error('SDK npm integrity mismatch')
      const archive = join(staging, 'sdk.tgz')
      await writeFile(archive, bytes)
      await exec('tar.exe', ['-xzf', archive, '-C', staging], { windowsHide: true })
      if (!sdkEntry(join(staging, 'package'))) throw new Error('SDK package mismatch')
      const target = join(root, sdkVersion)
      await rm(target, { recursive: true, force: true })
      await rename(join(staging, 'package'), target)
      const entry = installedSdk(root)
      if (!entry) throw new Error('SDK package entry missing')
      return entry
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  })
}
