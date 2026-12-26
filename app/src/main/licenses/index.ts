import { app, shell } from 'electron'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { ElectronLicense, PackageLicense } from '../../shared/help'
import { BUNDLED_ASSET_LICENSES } from './bundledAssets'

export function readHanulLicense(): Promise<string> {
  return readFile(join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'LICENSE'), 'utf8')
}

export async function readOpenSourceLicenses(): Promise<PackageLicense[]> {
  const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'dist', 'win-unpacked', 'resources')
  const packages: PackageLicense[] = JSON.parse(await readFile(join(resources, 'npm-licenses.json'), 'utf8'))
  return [...BUNDLED_ASSET_LICENSES, ...packages]
}

export async function openElectronLicense(kind: ElectronLicense): Promise<void> {
  if (kind !== 'electron' && kind !== 'chromium') throw new Error('알 수 없는 라이선스입니다')
  const root = dirname(process.execPath)
  const file = kind === 'chromium' ? 'LICENSES.chromium.html' : app.isPackaged ? 'LICENSE.electron.txt' : 'LICENSE'
  const error = await shell.openPath(join(root, file))
  if (error) throw new Error(error)
}
