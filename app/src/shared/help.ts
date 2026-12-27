import { t } from './i18n'
export interface HanulInfo {
  name: string
  version: string
  electron: string
  chromium: string
  node: string
  license: string
  copyright: string
}

export type UpdateCheck = { status: 'development' } | { status: 'latest' | 'downloading'; version: string } | { status: 'error'; message: string }

export function updateCheckMessage(result: UpdateCheck): string {
  switch (result.status) {
    case 'development': return t('update:devSkip')
    case 'latest': return t('update:latest')
    case 'downloading': return t('update:downloading', { version: result.version })
    case 'error': return result.message
  }
}

export function formatHanulInfo(info: HanulInfo): string {
  return [
    `${info.name} ${info.version}`,
    `Electron: ${info.electron}`,
    `Chromium: ${info.chromium}`,
    `Node: ${info.node}`,
    info.copyright,
    t('main:license', { license: info.license })
  ].join('\n')
}

export type ElectronLicense = 'electron' | 'chromium'

export interface PackageLicense {
  name: string
  version: string
  license: string
  documents: { file: string; text: string }[]
}

export type GithubPage = 'home' | 'issue'
