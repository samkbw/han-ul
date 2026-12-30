import { randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import { join } from 'node:path'
import { EDITOR_CHUNK_BYTES, type CopyHeader } from '../../shared/ipc-types'
import { logOp } from '../log'

interface Entry {
  owner: object
  file: string
  project: string
  start: number
  temp?: string
  nextStart?: number
}

async function headerOf(file: string): Promise<CopyHeader> {
  const parts: Buffer[] = []
  for await (const bytes of createReadStream(file)) {
    const end = bytes.indexOf(10)
    if (end < 0) { parts.push(bytes); continue }
    parts.push(bytes.subarray(0, end))
    try { return JSON.parse(Buffer.concat(parts).toString()) }
    catch { break }
  }
  throw new Error('Invalid working copy header')
}

export class WorkingCopies {
  private released = new WeakSet<object>()
  private entries = new Map<string, Entry>()
  constructor(private root: string) {}

  private dir(project: string) {
    return join(this.root, Buffer.from(project, 'utf8').toString('base64url'))
  }

  private entry(owner: object, id: string) {
    const entry = this.entries.get(id)
    if (!entry || entry.owner !== owner) throw new Error('Unknown working copy')
    return entry
  }

  release(owner: object) {
    this.released.add(owner)
    for (const [id, entry] of this.entries) if (entry.owner === owner) {
      this.entries.delete(id)
      if (entry.temp) void this.cleanup(entry.temp)
    }
  }

  private async cleanup(file: string) {
    await logOp('copy', 'cleanup', () => fs.rm(file, { force: true })).catch(() => {})
  }

  async list(owner: object, project: string, role: string) {
    return logOp('copy', 'list', async () => {
      const dir = this.dir(project)
      const names = await fs.readdir(dir).catch(error => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      const headers: CopyHeader[] = []
      for (const id of names) {
        if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id)) continue
        const file = join(dir, id)
        const h = await headerOf(file).catch(error => {
          if (error.code !== 'ENOENT') console.error('[copy]', id, error.code ?? 'invalid header')
        })
        if (!h || h.projectId !== project || h.copyId !== id) continue
        headers.push(h)
      }
      if (this.released.has(owner)) return []
      // 미니·방은 자기 것만, 본창은 닫힌 방의 것까지 이어받는다
      return headers.filter(h => {
        if (role !== 'main' && h.role !== role) return false
        const entry = this.entries.get(h.copyId)
        if (entry) return entry.owner === owner
        this.entries.set(h.copyId, { owner, project, file: join(dir, h.copyId), start: Buffer.byteLength(JSON.stringify(h)) + 1 })
        return true
      })
    })
  }

  async begin(owner: object, header: CopyHeader) {
    const { projectId: project } = header
    const id = header.copyId || randomUUID()
    const dir = this.dir(project)
    const entry: Entry = header.copyId ? this.entry(owner, id) : { owner, project, file: join(dir, id), start: 0 }
    if (entry.project !== project) throw new Error('Invalid project')
    this.entries.set(id, entry)
    return logOp('copy', 'begin ' + id, async () => {
      if (entry.temp) await this.cleanup(entry.temp)
      const temp = entry.temp = join(dir, randomUUID() + '.tmp')
      await fs.mkdir(dir, { recursive: true })
      const preamble = JSON.stringify({ ...header, copyId: id }) + '\n'
      entry.nextStart = Buffer.byteLength(preamble)
      await fs.writeFile(temp, preamble, { flag: 'wx' })
      return id
    })
  }

  async append(owner: object, id: string, bytes: Uint8Array) {
    const { temp } = this.entry(owner, id)
    if (!temp || !(bytes instanceof Uint8Array) || bytes.length > EDITOR_CHUNK_BYTES) throw new Error('Invalid copy chunk')
    await fs.appendFile(temp, bytes)
  }

  async commit(owner: object, id: string) {
    const entry = this.entry(owner, id)
    const { temp, file } = entry
    if (!temp) throw new Error('Missing temporary copy')
    await logOp('copy', 'commit ' + id, async () => {
      // 이전 본을 바꾸기 전에 새 본을 디스크에 확실히 쓴다(전원이 나가도 둘 중 하나는 온전하다)
      const handle = await fs.open(temp, 'r+')
      try { await handle.datasync() } finally { await handle.close() }
      await fs.rename(temp, file)
    })
    entry.start = entry.nextStart!
    entry.temp = undefined
  }

  async read(owner: object, id: string, offset: number) {
    const { file, start } = this.entry(owner, id)
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid offset')
    const handle = await fs.open(file, 'r')
    try {
      const bytes = new Uint8Array(EDITOR_CHUNK_BYTES)
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, start + offset)
      return bytes.subarray(0, bytesRead)
    } finally { await handle.close() }
  }

  async remove(owner: object, id: string) {
    const entry = this.entry(owner, id)
    await logOp('copy', 'remove ' + id, () => fs.rm(entry.file, { force: true }))
    if (entry.temp) await this.cleanup(entry.temp)
    this.entries.delete(id)
  }
}
