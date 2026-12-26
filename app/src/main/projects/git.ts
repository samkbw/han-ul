import { realFs, realFsp } from '../fs/realFs'
const { existsSync, mkdirSync, realpathSync, rmdirSync, lstatSync, statSync } = realFs
const { rm } = realFsp
import path from 'node:path'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import type { CloneProgress, Project } from '../../shared/ipc-types'
import { command, killChild, spawnCli, type SpawnCli } from '../adapters/process'
import { logOp, log } from '../log'
import { resolveInside } from './paths'

export function cloneName(input: string): string {
  if (typeof input !== 'string' || /[\s\x00-\x1f]/.test(input)) throw new Error('Git 주소를 확인해 주세요.')
  let pathname: string
  if (/^git@[a-z\d.-]+:[^/]/i.test(input)) pathname = input.slice(input.indexOf(':') + 1)
  else {
    let url: URL
    try { url = new URL(input) } catch { throw new Error('Git 주소를 확인해 주세요.') }
    if (!['https:', 'ssh:'].includes(url.protocol) || !url.hostname || url.password || (url.protocol === 'https:' && url.username) || url.search || url.hash) throw new Error('인증 정보 없는 HTTPS 또는 SSH Git 주소를 입력해 주세요.')
    pathname = url.pathname
  }
  const name = pathname.replace(/\/$/, '').split('/').pop()?.replace(/\.git$/i, '') ?? ''
  if (!/^[\p{L}\p{N}_.-]+$/u.test(name) || name === '.' || name === '..' || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw new Error('리포지토리 이름을 확인해 주세요.')
  return name
}
export class GitClones {
  private active = new Map<string, { child: ReturnType<SpawnCli>; target: string; cancelled: boolean; finished: Promise<void> }>()
  constructor(private emit: (event: CloneProgress) => void, private add: (name: string, folder: string) => Project, private spawnFn: SpawnCli = spawnCli, private kill = killChild) {}
  async available(): Promise<boolean> { try { await command(this.spawnFn, 'git', ['--version']); return true } catch { return false } }
  start(url: string, parent: string): string {
    const name = cloneName(url)
    if (typeof parent !== 'string' || !existsSync(parent) || !statSync(parent).isDirectory()) throw new Error('받을 폴더를 찾을 수 없습니다.')
    const root = realpathSync.native(parent), target = path.join(root, name)
    if (existsSync(target)) throw new Error('같은 이름의 폴더가 이미 있습니다.')
    mkdirSync(target)
    const created = lstatSync(target)
    const cloneId = randomUUID(), started = performance.now()
    let child: ReturnType<SpawnCli>
    try { child = this.spawnFn('git', ['clone', '--progress', url, target], undefined, root) }
    catch (e) { rmdirSync(target); throw e }
    let resolveFinished!: () => void
    const completion = new Promise<void>(resolve => { resolveFinished = resolve })
    const item = { child, target, cancelled: false, finished: completion }; this.active.set(cloneId, item)
    log.info('git', `clone ${cloneId} start`)
    let finished = false
    const finish = async (error?: string) => {
      if (finished) return; finished = true
      let project: Project | undefined
      try {
        if (item.cancelled || error) {
          const current = existsSync(target) ? lstatSync(target) : undefined
          if (path.dirname(target) !== root || (current && (current.isSymbolicLink() || current.ino !== created.ino || current.dev !== created.dev))) throw new Error('복제 폴더를 확인할 수 없습니다.')
          await rm(target, { recursive: true, force: true })
          if (item.cancelled) error = '복제를 중지했습니다.'
        } else if (!error) project = this.add(name, realpathSync.native(target))
      } catch { error = '복제 폴더를 정리하거나 등록하지 못했습니다.' }
      log.info('git', `clone ${cloneId} ${error ? 'error' : 'done'} ${Math.round(performance.now() - started)}ms`)
      this.active.delete(cloneId)
      this.emit({ cloneId, line: error ?? '복제를 마쳤습니다.', done: true, ...(error ? { error } : { project }) })
      resolveFinished()
    }
    createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', line => this.emit({ cloneId, line }))
    child.once('error', () => finish('Git을 실행하지 못했습니다. 설치 상태를 확인해 주세요.'))
    child.once('close', code => finish(code === 0 ? undefined : '복제를 마치지 못했습니다. 주소와 Git 로그인 상태를 확인해 주세요.'))
    return cloneId
  }
  async cancel(id: string): Promise<void> { const item = this.active.get(id); if (item) { item.cancelled = true; await this.kill(item.child); await item.finished } }
  async close(): Promise<void> { await Promise.all([...this.active.keys()].map(id => this.cancel(id))) }
}
export async function openExternalFile(root: string, file: string, outside: boolean, open: (file: string) => Promise<string>): Promise<void> {
  await logOp('files', 'openExternal', async () => {
    const target = resolveInside(root, file, outside)
    if (!existsSync(target)) throw new Error('파일을 찾을 수 없습니다.')
    const error = await open(target)
    if (error) throw new Error('기본 프로그램으로 파일을 열지 못했습니다.')
  })
}
