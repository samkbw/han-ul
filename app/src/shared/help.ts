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
    case 'development': return '개발 실행에서는 업데이트를 확인하지 않습니다'
    case 'latest': return '최신 버전을 사용 중입니다'
    case 'downloading': return `새 버전 ${result.version}를 받는 중입니다`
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
    `라이선스: ${info.license}`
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
