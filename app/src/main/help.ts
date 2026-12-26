import { app, shell } from 'electron'
import { join } from 'node:path'
import type { HanulInfo } from '../shared/help'

export function hanulInfo(): HanulInfo {
  return {
    name: '한울',
    version: app.getVersion(),
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    node: process.versions.node,
    license: 'MIT',
    copyright: '© 2026 samkbw'
  }
}

export async function openLogs(): Promise<void> {
  const error = await shell.openPath(join(app.getPath('appData'), 'han-ul', 'logs'))
  if (error) throw new Error(error)
}

/** The GitHub updater may return metadata without the release body. */
export async function githubReleaseNotes(version: string): Promise<string> {
  const response = await fetch('https://api.github.com/repos/samkbw/han-ul/releases/tags/v' + encodeURIComponent(version), {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(10000), redirect: 'error'
  })
  if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`)
  const release = await response.json() as { body?: unknown }
  return typeof release.body === 'string' ? release.body : ''
}
