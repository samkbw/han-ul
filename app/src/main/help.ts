import { t } from '../shared/i18n'
import { app, shell } from 'electron'
import { join } from 'node:path'
import type { GithubPage, HanulInfo } from '../shared/help'
import { logOp } from './log'

export function hanulInfo(): HanulInfo {
  return {
    name: t('common:appName'),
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

const GITHUB_PAGES: Record<GithubPage, string> = {
  home: 'https://github.com/samkbw/han-ul',
  issue: 'https://github.com/samkbw/han-ul/issues/new'
}
/** 기본 브라우저로 연다. 문제 신고에도 버전·로그 등은 붙이지 않는다(공개 글이라 사용자가 직접 적는다) */
export async function openGithub(page: GithubPage): Promise<void> {
  const url = GITHUB_PAGES[page]
  if (!url) throw new Error(t('main:pageUnavailable'))
  await logOp('help', `open github ${page}`, () => shell.openExternal(url))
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
