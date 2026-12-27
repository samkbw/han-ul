import { t } from '../../shared/i18n'
import path from 'node:path'
import { realFsp as fs } from '../fs/realFs'
import { log, logOp } from '../log'
import type { ProjectTask, ProjectTaskTerminal } from '../../shared/ipc-types'
import type { DB } from '../store/db'
import { readSetting, saveSetting } from '../store/settings'
import type { Terminals } from '../terminal'
import { defaultShell, terminalEnv, UTF8_SETUP } from '../terminal/shell'
import { cachedPaths } from './mentions'
import { isInside, resolveInside } from './paths'

const scriptName = /^[\w:@./][\w.:@/-]*$(?![\s\S])/
const buildsOutput = /^(?:build|rebuild|dist)(?::|$)/
const cleansOutput = /^(?:rebuild|dist)(?::|$)/
const buildKey = (projectId: string) => `projectTasks.build.${projectId}`

async function scriptsAt(file: string): Promise<string[]> {
  const data = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''))?.scripts
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []
  return Object.keys(data).filter(name => scriptName.test(name) && typeof data[name] === 'string' && data[name].trim())
}

async function verifyTask(root: string, task: ProjectTask): Promise<string> {
  if (!task || typeof task.manifest !== 'string' || typeof task.script !== 'string'
    || path.basename(task.manifest) !== 'package.json' || !scriptName.test(task.script)) throw new Error(t('main:invalidProjectTask'))
  const file = resolveInside(root, task.manifest)
  const scripts = await scriptsAt(file).catch(() => { throw new Error(t('main:packageUnreadable')) })
  if (!scripts.includes(task.script)) throw new Error(t('main:projectTaskChanged'))
  return path.dirname(file)
}

async function npmOnPath(root: string): Promise<string> {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue
    const file = await fs.realpath(path.join(dir, 'npm.cmd')).catch(() => undefined)
    if (file && !isInside(root, file) && (await fs.stat(file).catch(() => undefined))?.isFile()) return file
  }
  throw new Error(t('main:npmMissing'))
}

export class ProjectTasks {
  private active = new Map<string, { terminal: ProjectTaskTerminal; owner: number; outputDir?: string; cleans: boolean }>()
  private owners = new Map<number, AbortController>()

  constructor(private db: DB, private terminals: Pick<Terminals, 'open' | 'close'>, private rootOf: (projectId: string) => string) {}

  get running(): boolean { return this.active.size > 0 }

  resetOwner(owner: number): void {
    this.owners.get(owner)?.abort()
    this.owners.delete(owner)
  }

  async list(projectId: string): Promise<{ tasks: ProjectTask[]; defaultBuild?: ProjectTask }> {
    return logOp('project-tasks', `list ${projectId}`, async () => {
      const root = await fs.realpath(this.rootOf(projectId))
      const manifests = (await cachedPaths(root)).filter(file => path.posix.basename(file) === 'package.json' && !file.endsWith('/'))
      const tasks: ProjectTask[] = []
      for (const manifest of manifests) {
        try { for (const script of await scriptsAt(resolveInside(root, manifest))) tasks.push({ manifest, script }) }
        catch { log.warn('project-tasks', 'package.json을 읽지 못해 작업 목록에서 건너뜀') }
      }
      const saved = readSetting(this.db, buildKey(projectId))
      const defaultBuild = saved ? tasks.find(task => JSON.stringify(task) === saved) : undefined
      return { tasks, defaultBuild }
    })
  }

  private saveBuild(projectId: string, task: ProjectTask): void {
    saveSetting(this.db, buildKey(projectId), JSON.stringify({ manifest: task.manifest, script: task.script }))
  }

  async setBuild(projectId: string, task: ProjectTask): Promise<void> {
    await verifyTask(this.rootOf(projectId), task)
    this.saveBuild(projectId, task)
  }

  async run(projectId: string, task: ProjectTask, owner: number, setBuild = false): Promise<ProjectTaskTerminal> {
    const lifetime = this.owners.get(owner) ?? new AbortController()
    this.owners.set(owner, lifetime)
    return logOp('project-tasks', `run ${projectId}`, async () => {
      const root = await fs.realpath(this.rootOf(projectId))
      const cwd = await verifyTask(root, task)
      const directory = cwd.toLowerCase()
      const key = JSON.stringify([directory, task.script])
      const npm = await npmOnPath(root)
      if (lifetime.signal.aborted) throw new Error(t('main:taskCancelled'))
      const running = this.active.get(key)
      if (running) {
        if (running.owner !== owner || running.terminal.projectId !== projectId) throw new Error(t('main:taskElsewhere'))
        if (setBuild) this.saveBuild(projectId, task)
        return { ...running.terminal, reused: true }
      }

      const isBuild = setBuild || buildsOutput.test(task.script) ||
        readSetting(this.db, buildKey(projectId)) === JSON.stringify({ manifest: task.manifest, script: task.script })
      const outputDir = isBuild ? directory : undefined
      const cleans = cleansOutput.test(task.script)
      if (outputDir) {
        const conflicting = [...this.active.values()].find(run => run.outputDir === outputDir && (cleans || run.cleans))
        if (conflicting) throw new Error(t('main:taskConflict', { title: conflicting.terminal.title }))
      }

      const env = terminalEnv({ ...process.env, HANUL_TASK_NPM: npm, HANUL_TASK_SCRIPT: task.script })
      const { file } = defaultShell(env)
      const args = ['-NoLogo', '-NoProfile', '-Command', `${UTF8_SETUP}; & $env:HANUL_TASK_NPM run $env:HANUL_TASK_SCRIPT; exit $LASTEXITCODE`]
      const folder = path.posix.dirname(task.manifest)
      const title = folder === '.' ? task.script : `${task.script} · ${folder}`
      if (setBuild) this.saveBuild(projectId, task)
      const terminalId = this.terminals.open({ file, args, env, cwd, label: `task ${title}`, owner, onExit: () => this.active.delete(key) })
      const terminal = { terminalId, projectId, title }
      this.active.set(key, { terminal, owner, outputDir, cleans })
      return terminal
    })
  }

  async stop(terminalId: string, owner: number): Promise<void> {
    if ([...this.active.values()].some(run => run.owner === owner && run.terminal.terminalId === terminalId)) await this.terminals.close(terminalId, true)
  }
}
