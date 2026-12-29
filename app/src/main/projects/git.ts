import { gitProgram } from '../fs/gitProgram'
import { t } from '../../shared/i18n'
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
  if (typeof input !== 'string' || /[\s\x00-\x1f]/.test(input)) throw new Error(t('main:gitUrl'))
  let pathname: string
  if (/^git@[a-z\d.-]+:[^/]/i.test(input)) pathname = input.slice(input.indexOf(':') + 1)
  else {
    let url: URL
    try { url = new URL(input) } catch { throw new Error(t('main:gitUrl')) }
    if (!['https:', 'ssh:'].includes(url.protocol) || !url.hostname || url.password || (url.protocol === 'https:' && url.username) || url.search || url.hash) throw new Error(t('main:gitUrlScheme'))
    pathname = url.pathname
  }
  const name = pathname.replace(/\/$/, '').split('/').pop()?.replace(/\.git$/i, '') ?? ''
  if (!/^[\p{L}\p{N}_.-]+$/u.test(name) || name === '.' || name === '..' || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw new Error(t('main:repoName'))
  return name
}
export class GitClones {
  private active = new Map<string, { child: ReturnType<SpawnCli>; target: string; cancelled: boolean; finished: Promise<void> }>()
  constructor(private emit: (event: CloneProgress) => void, private add: (name: string, folder: string) => Project, private spawnFn: SpawnCli = spawnCli, private kill = killChild) {}
  async available(): Promise<boolean> { try { await command(this.spawnFn, gitProgram(), ['--version']); return true } catch { return false } }
  start(url: string, parent: string): string {
    const name = cloneName(url)
    if (typeof parent !== 'string' || !existsSync(parent) || !statSync(parent).isDirectory()) throw new Error(t('main:cloneParent'))
    const root = realpathSync.native(parent), target = path.join(root, name)
    if (existsSync(target)) throw new Error(t('main:folderExists'))
    mkdirSync(target)
    const created = lstatSync(target)
    const cloneId = randomUUID(), started = performance.now()
    let child: ReturnType<SpawnCli>
    try { child = this.spawnFn(gitProgram(root), ['clone', '--progress', url, target], undefined, root, { GIT_TERMINAL_PROMPT: '0' }) }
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
          if (path.dirname(target) !== root || (current && (current.isSymbolicLink() || current.ino !== created.ino || current.dev !== created.dev))) throw new Error(t('main:cloneFolderCheck'))
          await rm(target, { recursive: true, force: true })
          if (item.cancelled) error = t('main:cloneStopped')
        } else if (!error) project = this.add(name, realpathSync.native(target))
      } catch { error = t('main:cloneCleanup') }
      log.info('git', `clone ${cloneId} ${error ? 'error' : 'done'} ${Math.round(performance.now() - started)}ms`)
      this.active.delete(cloneId)
      this.emit({ cloneId, line: error ?? t('main:cloneDone'), done: true, ...(error ? { error } : { project }) })
      resolveFinished()
    }
    createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', line => this.emit({ cloneId, line }))
    child.once('error', () => finish(t('main:gitRunFailed')))
    child.once('close', code => finish(code === 0 ? undefined : t('main:cloneFailed')))
    return cloneId
  }
  async cancel(id: string): Promise<void> { const item = this.active.get(id); if (item) { item.cancelled = true; await this.kill(item.child); await item.finished } }
  async close(): Promise<void> { await Promise.all([...this.active.keys()].map(id => this.cancel(id))) }
}
export async function openExternalFile(root: string, file: string, outside: boolean, open: (file: string) => Promise<string>): Promise<void> {
  await logOp('files', 'openExternal', async () => {
    const target = resolveInside(root, file, outside)
    if (!existsSync(target)) throw new Error(t('main:fileMissing'))
    const error = await open(target)
    if (error) throw new Error(t('main:openExternalFailed'))
  })
}
