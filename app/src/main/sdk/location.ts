import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import packageJson from '../../../package.json'

export const sdkName = '@anthropic-ai/claude-agent-sdk'
export const sdkVersion = packageJson.devDependencies[sdkName]

export function installedSdk(root: string, version = sdkVersion): string | undefined {
  return sdkEntry(join(root, version), version)
}

export function sdkEntry(directory: string, version = sdkVersion): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
    if (manifest.name !== sdkName || manifest.version !== version) return undefined
    const entry = join(directory, manifest.main)
    return existsSync(entry) ? pathToFileURL(entry).href : undefined
  } catch { return undefined }
}

export function localSdk(): string {
  return pathToFileURL(require.resolve(sdkName)).href
}

// Tests run in plain Node. Only the Electron main process has app and dialog.
export function sdkLocation(): { root: string; packaged: boolean } {
  const { app } = require('electron') as typeof import('electron')
  return { root: app ? join(app.getPath('userData'), 'sdk', 'claude-agent-sdk') : '', packaged: app?.isPackaged ?? false }
}

export function existingSdk(): string | undefined {
  const { root, packaged } = sdkLocation()
  return packaged ? installedSdk(root) : localSdk()
}
