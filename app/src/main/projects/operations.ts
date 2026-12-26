import { realFsp as fs } from '../fs/realFs'
import path from 'node:path'
import { logOp } from '../log'
import { isInside, resolveInside, toRel } from './paths'

export function validateName(name: string): void {
  if (typeof name !== 'string' || !name.trim() || /[\\/:*?"<>|\x00-\x1f]/.test(name) ||
      /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) {
    throw new Error('사용할 수 없는 이름입니다. 빈 이름·금지 문자·Windows 예약 이름은 쓸 수 없습니다.')
  }
}

function entryPath(root: string, rel: string): string {
  const target = resolveInside(root, rel)
  if (target.toLowerCase() === resolveInside(root, '').toLowerCase()) {
    throw new Error('프로젝트 루트 폴더는 바꾸거나 지울 수 없습니다.')
  }
  return target
}

async function unused(target: string): Promise<void> {
  try {
    await fs.lstat(target)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw e
  }
  throw new Error('같은 이름의 파일이나 폴더가 이미 있습니다. 덮어쓸 수 없습니다.')
}

export function createEntry(root: string, dir: string, name: string, isDir: boolean): Promise<string> {
  return logOp('files', `create ${dir}/${name}`, async () => {
    validateName(name)
    const parent = resolveInside(root, dir)
    const target = resolveInside(root, toRel(root, path.join(parent, name)))
    await unused(target)
    if (isDir) await fs.mkdir(target)
    else await fs.writeFile(target, '', { flag: 'wx' })
    return toRel(root, target)
  })
}

export function renameEntry(root: string, rel: string, name: string): Promise<string> {
  return logOp('files', `rename ${rel} -> ${name}`, async () => {
    validateName(name)
    const source = entryPath(root, rel)
    const target = path.join(path.dirname(source), name)
    resolveInside(root, toRel(root, target))
    if (source === target) return toRel(root, source)
    if (process.platform !== 'win32' || source.toLowerCase() !== target.toLowerCase()) await unused(target)
    await fs.rename(source, target)
    return toRel(root, target)
  })
}

/** 파일·폴더를 dir 안에 복사한다. 같은 이름이 있으면 VS Code처럼 'copy'를 붙인다 */
export function copyEntry(root: string, rel: string, dir: string): Promise<string> {
  return logOp('files', `copy ${rel} -> ${dir}`, async () => {
    const real = resolveInside(root, '')
    const source = entryPath(root, rel)
    if ((await fs.lstat(path.resolve(real, rel))).isSymbolicLink()) throw new Error('링크는 복사할 수 없습니다.')
    const parent = resolveInside(root, dir)
    if (isInside(source, parent)) throw new Error('폴더를 자기 자신이나 하위 폴더로 복사할 수 없습니다.')
    const ext = (await fs.stat(source)).isDirectory() ? '' : path.extname(source)
    const base = path.basename(source, ext)
    for (let count = 0; ; count++) {
      const target = path.join(parent, `${base}${count ? ` copy${count > 1 ? ` ${count}` : ''}` : ''}${ext}`)
      if (await fs.lstat(target).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e })) continue
      await fs.cp(source, target, { recursive: true, force: false, errorOnExist: true })
      return toRel(real, target)
    }
  })
}

export function trashEntry(
  root: string, rels: string | string[], confirm: () => Promise<boolean>, trash: (file: string) => Promise<void>
): Promise<boolean> {
  const list = [rels].flat()
  return logOp('files', `trash ${list.join(', ')}`, async () => {
    list.forEach(rel => entryPath(root, rel))
    if (!list.length || !(await confirm())) return false
    for (const rel of list) await trash(entryPath(root, rel))
    return true
  })
}
