import { execFile } from 'node:child_process'
import { realFsp as fs } from '../fs/realFs'
import path from 'node:path'
import { log, logOp } from '../log'
import { isInside } from './paths'

interface MentionEntry { path: string; name: string; type: 'file' | 'directory' }

const limit = 100
const scanTimeoutMs = 10_000
const maxListingBytes = 20_000_000
const excluded = ['.git', 'node_modules', 'dist', 'build', '.next', '.nuxt', '.DS_Store', 'Thumbs.db', '*.log', '.env', '.env.*', 'npm-debug.log*']
const cache = new Map<string, Promise<string[]>>()

async function findRipgrep(root: string): Promise<string | undefined> {
  const executable = process.platform === 'win32' ? 'rg.exe' : 'rg'
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue
    const candidate = path.join(dir, executable)
    if (isInside(root, candidate)) continue
    const real = await fs.realpath(candidate).catch(() => undefined)
    if (real && !isInside(root, real) && (await fs.stat(real).catch(() => undefined))?.isFile()) return real
  }
}

function ripgrepFiles(binary: string, root: string): Promise<string[]> {
  const args = ['--files', '--null', '--no-config', '--hidden', '--no-require-git', ...excluded.flatMap(glob => ['--glob', `!${glob}`])]
  return new Promise((resolve, reject) => {
    execFile(binary, args, { cwd: root, windowsHide: true, timeout: scanTimeoutMs, maxBuffer: maxListingBytes }, (error, stdout) => {
      if (error && error.code !== 1 && !stdout.includes('\0')) { reject(error); return }
      if (error && error.code !== 1) log.warn('mentions', 'ripgrep returned a partial listing')
      // NUL separation keeps the boundaries of paths containing whitespace.
      resolve(stdout.split('\0').slice(0, -1).map(file => file.split(path.sep).join('/')))
    })
  })
}

interface IgnoreRule { parent: string; glob: RegExp; nameOnly: boolean; directoriesOnly: boolean; ignore: boolean }

function ignoreGlob(pattern: string): RegExp {
  const literal = (character: string) => character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  let regex = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '\\' && i + 1 < pattern.length) regex += literal(pattern[++i])
    else if (c === '?') regex += '[^/]'
    else if (c === '*') {
      const start = i
      while (pattern[i + 1] === '*') i++
      if (i === start + 1 && (start === 0 || pattern[start - 1] === '/')) {
        if (pattern[i + 1] === '/') { regex += '(?:[^/]+/)*'; i++; continue }
        if (i === pattern.length - 1) { regex += '[\\s\\S]*'; continue }
      }
      regex += '[^/]*'
    } else if (c === '[') {
      const group = /^\[(!?)(\]?(?:\\.|[^\]\\])+)]/.exec(pattern.slice(i))
      if (!group) { regex += '\\['; continue }
      const [, negate, chars] = group
      const body = chars.replaceAll('[', '\\[').replaceAll(']', '\\]').replace(/^\^/, '\\^')
      try {
        new RegExp(`[${negate ? '^' : ''}${body}]`)
        regex += `(?!/)[${negate ? '^' : ''}${body}]`
        i += group[0].length - 1
      } catch {
        regex += '\\['
      }
    } else regex += literal(c)
  }
  return new RegExp(`^${regex}$(?![\\s\\S])`)
}

export async function ignoreRules(folder: string, parent: string): Promise<IgnoreRule[]> {
  const info = await fs.lstat(path.join(folder, '.gitignore')).catch(() => undefined)
  if (!info?.isFile() || info.size > 1024 * 1024) return []
  const text = await fs.readFile(path.join(folder, '.gitignore'), 'utf8').catch(() => '')
  return text.replace(/^\uFEFF/, '').split(/\r?\n/).flatMap(line => {
    if (!line || line.startsWith('#')) return []
    const ignore = !line.startsWith('!')
    const glob = (ignore ? line : line.slice(1)).replace(/(?<!\\) +$/, '')
    if (!glob) return []
    const directoriesOnly = glob.endsWith('/')
    const pattern = directoriesOnly ? glob.slice(0, -1) : glob
    return [{ parent, glob: ignoreGlob(pattern.replace(/^\//, '')), nameOnly: !pattern.includes('/'), directoriesOnly, ignore }]
  })
}

export function ignoredByRules(rel: string, directory: boolean, rules: readonly IgnoreRule[]): boolean {
  let ignored = false
  for (const rule of rules) {
    if (rule.directoriesOnly && !directory) continue
    const input = rule.nameOnly ? path.posix.basename(rel) : rel.slice(rule.parent.length ? rule.parent.length + 1 : 0)
    if (rule.glob.test(input)) ignored = rule.ignore
  }
  return ignored
}

async function walkFiles(root: string): Promise<string[]> {
  const deadline = Date.now() + scanTimeoutMs
  const pending = [{ relative: '', rules: [] as IgnoreRule[] }]
  const files: string[] = []
  let bytes = 0
  // Without ripgrep, use the same workspace root and never follow project links.
  for (let i = 0; i < pending.length && Date.now() < deadline && bytes < maxListingBytes; i++) {
    const { relative, rules } = pending[i]
    const folder = await fs.realpath(path.join(root, relative)).catch(() => undefined)
    if (!folder || !isInside(root, folder)) continue
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => [])
    const inherited = [...rules, ...await ignoreRules(folder, relative)]
    for (const entry of entries) {
      if (entry.isSymbolicLink() || excluded.some(glob => path.posix.matchesGlob(entry.name, glob))) continue
      const rel = relative ? `${relative}/${entry.name}` : entry.name
      if (ignoredByRules(rel, entry.isDirectory(), inherited)) continue
      if (entry.isDirectory()) pending.push({ relative: rel, rules: inherited })
      else if (entry.isFile()) {
        files.push(rel)
        bytes += Buffer.byteLength(rel) + 1
        if (bytes >= maxListingBytes) break
      }
    }
  }
  if (Date.now() >= deadline || bytes >= maxListingBytes) log.warn('mentions', 'workspace listing reached its limit')
  return files
}

async function indexPaths(root: string): Promise<string[]> {
  const rg = await findRipgrep(root)
  const files = rg ? await ripgrepFiles(rg, root).catch(() => walkFiles(root)) : await walkFiles(root)
  const directories = new Set<string>()
  for (const file of files) {
    for (let slash = file.indexOf('/'); slash !== -1; slash = file.indexOf('/', slash + 1)) {
      directories.add(file.slice(0, slash + 1))
    }
  }
  return [...directories, ...files]
}

export function cachedPaths(root: string): Promise<string[]> {
  const cached = cache.get(root)
  if (cached) return cached
  const listing = logOp('mentions', 'workspace listing', () => indexPaths(root))
  cache.set(root, listing)
  void listing.then(() => {
    setTimeout(() => { if (cache.get(root) === listing) cache.delete(root) }, 5000).unref()
  }, () => { if (cache.get(root) === listing) cache.delete(root) })
  return listing
}

/** Reward consecutive letters and segment or camel-case starts, as in the extension's file index. */
function fuzzyScore(candidate: string, query: string, lower: string, start: number): number {
  let position = start - 1
  let score = 0
  for (let i = 0; i < query.length; i++) {
    const next = lower.indexOf(query[i], position + 1)
    if (next === -1) return -Infinity
    const gap = next - position - 1
    if (i > 0) score += gap === 0 ? 4 : -(3 + gap)
    if (next === 0 || '/\\-_. '.includes(candidate[next - 1])) score += 8
    else if (/[a-z]/.test(candidate[next - 1]) && /[A-Z]/.test(candidate[next])) score += 6
    position = next
  }
  return score
}

export function rankMentionPaths(paths: string[], input: string): MentionEntry[] {
  const query = input.toLowerCase().replaceAll('\\', '/').replace(/^\.?\//, '')
  const prefix = query.slice(0, query.lastIndexOf('/') + 1)
  const actualPrefix = prefix && paths.find(file => file.toLowerCase() === prefix)
  const needle = query.slice(actualPrefix ? prefix.length : 0).slice(0, 64)
  const candidates = actualPrefix ? paths.filter(file => file !== actualPrefix && file.startsWith(actualPrefix)) : paths
  const picked = !needle
    ? candidates.filter(file => !file.slice(actualPrefix?.length ?? 0, -1).includes('/')).sort().slice(0, limit)
    : candidates.map(file => {
      const candidate = file.slice(actualPrefix?.length ?? 0)
      const lower = candidate.toLowerCase()
      const filename = path.posix.basename(lower)
      const basenameStart = candidate.replace(/\/$/, '').lastIndexOf('/') + 1
      const fuzzy = Math.max(fuzzyScore(candidate, needle, lower, 0), fuzzyScore(candidate, needle, lower, basenameStart))
      const exact = filename === needle || path.posix.parse(filename).name === needle
      return { file, score: fuzzy + Math.max(0, 32 - (lower.length >> 2)), priority: exact ? (file.includes('test') ? 1 : 0) : 2 }
    }).filter(result => Number.isFinite(result.score))
      .sort((a, b) => b.score - a.score).slice(0, 1000)
      .map((result, rank) => ({ ...result, rank: result.file.includes('test') ? rank * 1.05 : rank }))
      .sort((a, b) => a.priority - b.priority || a.rank - b.rank)
      .slice(0, limit).map(({ file }) => file)
  return picked.map(file => ({ path: file, name: path.posix.basename(file), type: file.endsWith('/') ? 'directory' : 'file' }))
}

export async function searchMentions(rootPath: string, query: string): Promise<MentionEntry[]> {
  const root = await fs.realpath(rootPath)
  return rankMentionPaths(await cachedPaths(root), query)
}
