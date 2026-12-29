// 애드온 폴더의 파일: 폴더 밖 경로·심볼릭 링크를 막고, 허용을 붙일 내용 해시를 만든다.
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ADDON_MANIFEST, addonPath, type AddonManifest } from '../../shared/addons'
import { t } from '../../shared/i18n'

const BOM = '\ufeff'

/** 폴더 안 모든 파일의 상대 경로(addon.json 제외). 링크가 있으면 거절한다 */
export function addonFiles(root: string): string[] {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(path.join(root, dir)).sort()) {
      const relative = dir ? `${dir}/${name}` : name
      const stat = lstatSync(path.join(root, relative))
      if (stat.isSymbolicLink()) throw new Error(t('main:addonLink', { file: relative }))
      if (stat.isDirectory()) walk(relative)
      else if (relative !== ADDON_MANIFEST) found.push(relative)
    }
  }
  if (lstatSync(root).isSymbolicLink()) throw new Error(t('main:addonLink', { file: path.basename(root) }))
  walk('')
  return found
}

/** 폴더 안 파일의 실제 위치. 중간 폴더까지 링크가 아닌지 본다 */
export function addonFile(root: string, input: string): string {
  const relative = addonPath(input)
  if (lstatSync(root).isSymbolicLink()) throw new Error(t('main:addonLink', { file: path.basename(root) }))
  let current = root
  for (const part of relative.split('/')) {
    current = path.join(current, part)
    if (lstatSync(current).isSymbolicLink()) throw new Error(t('main:addonLink', { file: relative }))
  }
  return current
}

export function writeAddonFile(root: string, input: string, content: string | Buffer): void {
  const relative = addonPath(input)
  const target = path.join(root, relative)
  mkdirSync(path.dirname(target), { recursive: true })
  // Windows PowerShell 5.1은 BOM이 없는 .ps1을 UTF-8이 아닌 시스템 문자표로 읽는다
  const bom = typeof content === 'string' && relative.toLowerCase().endsWith('.ps1') && !content.startsWith(BOM)
  writeFileSync(target, bom ? BOM + content : content)
}

/** 파일과, 실행 결과를 바꾸는 값(종류·쓰는 것·파일 내용)의 해시. 이름·설명·그림은 넣지 않는다. 한 번에 읽어 허용한 내용과 여는 내용이 같다 */
export function readAddon(root: string, manifest: AddonManifest, tracked?: string[]): { revision: string; files: Map<string, Buffer> } {
  const names = new Set(tracked ?? addonFiles(root))
  if (manifest.entry) names.add(manifest.entry)
  for (const script of manifest.uses.scripts) names.add(script)
  const files = new Map<string, Buffer>()
  for (const file of names) {
    try { files.set(file, readFileSync(addonFile(root, file))) }
    catch (error) {
      // 사라진 파일은 해시와 다음 허용 목록에서 빠진다. 실행 파일은 실제로 열 때도 확인한다.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const { kind, entry, content, skill, uses } = manifest
  const hash = createHash('sha256').update(JSON.stringify([kind, entry, content, skill, uses]))
  for (const [file, data] of files) hash.update(JSON.stringify([file, data.length])).update(data)
  return { revision: hash.digest('hex'), files }
}

export function readAddonText(bytes: Buffer): string {
  const text = bytes.toString('utf8')
  return text.startsWith(BOM) ? text.slice(1) : text
}
