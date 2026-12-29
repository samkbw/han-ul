// 애드온 저장: 내용은 addons/<id>/, 초안·허용 기록·애드온별 저장값은 addon-data/에 둔다(내보내기에 섞이지 않게).
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  ADDON_FORMAT, ADDON_MANIFEST, addonAsks, addonName, addonPath, checkAddonDraft, checkAddonManifest,
  type Addon, type AddonDraft, type AddonList, type AddonManifest, type AddonProposal
} from '../../shared/addons'
import { t } from '../../shared/i18n'
import { errMsg, log, logOpSync } from '../log'
import { addonFile, addonFiles, readAddon, readAddonText, writeAddonFile } from './files'

type Entry = { files?: string[]; request?: string; updatedAt?: number; createdAt: number; position: number; imported?: boolean; approved?: string }
type State = { requests?: Record<string, string>; entries: Record<string, Entry>; favoritesMoved?: string[] }
type Draft = AddonDraft & { baseRevision?: string; tested?: string; tests?: Record<string, boolean>; id: string; addonId?: string; conversationId: string }
export type OldFavorite = { id: string; title: string; form: string; content: string; skill: boolean }

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

/** 쓰다가 꺼져도 반쯤 쓴 파일이 남지 않게 옆에 쓰고 바꾼다 */
function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2))
  renameSync(`${file}.tmp`, file)
}

export class AddonRepository {
  private readonly root: string
  private readonly data: string
  private state: State

  constructor(userData: string, private readonly alwaysAllow = () => false) {
    this.root = path.join(userData, 'addons')
    this.data = path.join(userData, 'addon-data')
    mkdirSync(this.root, { recursive: true })
    const file = path.join(this.data, 'state.json')
    this.state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as State : { entries: {} }
  }

  private saveState(): void { writeJson(path.join(this.data, 'state.json'), this.state) }
  /** 기록이 없는 폴더는 한울이 만든 것인지 알 수 없으므로 가져온 것처럼 처음에 묻는다 */
  private entry(id: string, imported = true): Entry {
    return this.state.entries[id] ??= { ...(imported ? { imported } : {}), createdAt: Date.now(), position: Math.max(0, ...Object.values(this.state.entries).map(item => item.position)) + 1 }
  }
  private draftFile(id: string): string {
    if (!ID.test(id)) throw new Error(t('main:addonDraftMissing'))
    return path.join(this.data, 'drafts', `${id}.json`)
  }

  dir(id: string): string {
    if (!ID.test(id) || !existsSync(path.join(this.root, id))) throw new Error(t('main:addonMissing'))
    return path.join(this.root, id)
  }

  manifest(id: string): AddonManifest {
    return checkAddonManifest(JSON.parse(readFileSync(path.join(this.dir(id), ADDON_MANIFEST), 'utf8')))
  }

  private snapshot(id: string) {
    const manifest = this.manifest(id)
    const { request, updatedAt, createdAt, position, imported, approved, files: tracked } = this.entry(id)
    const { revision, files } = readAddon(this.dir(id), manifest, tracked)
    const addon: Addon = { ...manifest, id, request, updatedAt, createdAt, position, revision, imported: imported === true, needsApproval: (imported === true || (addonAsks(manifest) && !this.alwaysAllow())) && approved !== revision }
    return { addon, files, manifest }
  }

  get(id: string): Addon { return this.snapshot(id).addon }

  /** 허용된 지금 내용을 통째로 읽는다. 허용 뒤 바뀌었으면 거절한다 */
  approved(id: string): { addon: Addon; files: Map<string, Buffer> } {
    const { addon, files } = this.snapshot(id)
    if (addon.needsApproval) throw new Error(t('main:addonChanged'))
    return { addon, files }
  }

  list(): AddonList {
    return logOpSync('addons', '목록 읽기', () => {
      const result: AddonList = { items: [], broken: [] }
      for (const id of readdirSync(this.root).filter(name => ID.test(name))) {
        try { result.items.push(this.get(id)) }
        catch (e) { log.warn('addons', `읽을 수 없는 애드온 ${id}: ${errMsg(e)}`); result.broken.push({ id, error: errMsg(e) }) }
      }
      result.items.sort((a, b) => a.position - b.position)
      return result
    })
  }

  read(id: string): AddonManifest & { id: string; files: { path: string; content: string }[] } {
    const { manifest, files } = this.snapshot(id)
    return { id, ...manifest, files: Array.from(files, ([path, bytes]) => ({ path, content: readAddonText(bytes) })) }
  }

  /** 초안은 저장 전까지 목록에 나오지 않는다. 고치기는 준 파일만 바꾸고 나머지는 원래 것을 쓴다 */
  propose(conversationId: string, input: unknown, request?: string): string {
    return logOpSync('addons', '초안 만들기', () => {
      const value = input as Record<string, unknown>
      const addonId = value?.id === undefined ? undefined : String(value.id)
      const given = Array.isArray(value?.files) ? value.files as { path: unknown; content: unknown }[] : []
      const changed = new Set(given.map(file => addonPath(file?.path).toLowerCase()))
      const original = addonId ? this.snapshot(addonId) : undefined
      const kept = []
      if (original) for (const [path, bytes] of original.files)
        if (!changed.has(path.toLowerCase())) kept.push({ path, content: readAddonText(bytes) })
      const old = original?.manifest
      const caution = old && typeof value.caution === 'string' && !value.caution.trim() ? undefined : value.caution === undefined ? old?.caution : value.caution
      const inputManifest = { card: old?.card, ...value, caution }
      // 새로 지정한 실행 파일도 초안에 담아 시험과 저장에 같은 내용을 쓴다.
      if (addonId && original) {
        const next = checkAddonManifest(inputManifest)
        for (const name of [next.entry, ...next.uses.scripts]) {
          if (!name || original.files.has(name) || changed.has(name.toLowerCase())) continue
          const dir = this.dir(addonId)
          if (!existsSync(path.join(dir, name))) throw new Error(t('main:addonFileMissing', { file: name }))
          kept.push({ path: name, content: readAddonText(readFileSync(addonFile(dir, name))) })
          changed.add(name.toLowerCase())
        }
      }
      const draft: Draft = { ...checkAddonDraft({ ...inputManifest, files: [...kept, ...given] }), id: randomUUID(), addonId, baseRevision: original?.addon.revision, conversationId }
      // 바꾸지 않은 파일은 저장할 때 원래 폴더에서 그대로 옮긴다(글이 아닌 파일이 깨지지 않게)
      draft.files = draft.files.filter(file => changed.has(file.path.toLowerCase()))
      writeJson(this.draftFile(draft.id), draft)
      if (request) { (this.state.requests ??= {})[draft.id] = request; this.saveState() }
      return draft.id
    })
  }

  private drafts(): Draft[] {
    const dir = path.join(this.data, 'drafts')
    if (!existsSync(dir)) return []
    return readdirSync(dir).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as Draft)
  }

  proposals(mine: (conversationId: string) => boolean): AddonProposal[] {
    return this.drafts().filter(draft => mine(draft.conversationId)).map(d => { const { id, addonId, manifest, files } = d; return ({
      ...(d.tests && d.tested === this.digest(d) ? { tests: d.tests } : {}),
      ...manifest, id, ...(addonId ? { addonId } : {}), files: files.map(file => ({ path: file.path, bytes: Buffer.byteLength(file.content) }))
    }) })
  }

  private digest(d: Draft) {
    return createHash('sha256').update(JSON.stringify([d.manifest, d.files, d.addonId && this.get(d.addonId).revision])).digest('hex')
  }

  /** 시험할 수 있는 초안의 스크립트 */
  draftScripts(id: string): string[] {
    const manifest = this.drafts().find(item => item.id === id)?.manifest
    return manifest?.kind === 'script' ? [manifest.entry!] : manifest?.kind === 'page' ? manifest.uses.scripts : []
  }

  trial(id: string, mine: (id: string) => boolean, file?: string) {
    const d = this.drafts().find(item => item.id === id && mine(item.conversationId))
    if (!d) throw new Error(t('main:addonDraftMissing'))
    const m = checkAddonManifest(d.manifest)
    const choices = m.kind === 'page' ? m.uses.scripts : []
    const script = m.kind === 'script' && file === undefined ? m.entry : file && choices.includes(file) ? file : undefined
    if (!script) throw new Error(t('main:addonInvalid', { field: 'file [' + choices.join(', ') + ']' }))
    const digest = this.digest(d)
    const current = () => {
      const now = this.drafts().find(item => item.id === id)
      if (!now || this.digest(now) !== digest) throw new Error(t('main:addonChanged'))
      return now
    }
    const imported = !!d.addonId && this.entry(d.addonId).imported === true
    return { script, manifest: m, imported, needsApproval: imported || !this.alwaysAllow(), prepare: () => {
      current()
      const dir = path.join(this.data, 'trials', randomUUID())
      mkdirSync(dir, { recursive: true })
      const clean = () => rmSync(dir, { recursive: true, force: true })
      try {
        if (d.addonId) for (const [name, bytes] of this.snapshot(d.addonId).files)
          if (!d.files.some(f => f.path.toLowerCase() === name.toLowerCase())) writeAddonFile(dir, name, bytes)
        for (const f of d.files) writeAddonFile(dir, f.path, f.content)
        writeJson(path.join(dir, ADDON_MANIFEST), m)
        return { dir, clean }
      } catch (e) { clean(); throw e }
    }, record: (success: boolean) => {
      const now = current()
      writeJson(this.draftFile(id), { ...now, tested: digest, tests: { ...(now.tested === digest ? now.tests : {}), [script]: success } })
    } }
  }

  order(ids: string[]) {
    const all = new Set(this.list().items.map(a => a.id))
    if (!Array.isArray(ids) || ids.length !== all.size || !ids.every(id => all.delete(id))) throw new Error(t('main:addonChanged'))
    ids.forEach((id, i) => { this.entry(id).position = i + 1 })
    this.saveState()
  }

  private revise(m: AddonManifest, patch: Partial<AddonManifest>) {
    const { description, usage, caution, card } = patch
    if (m.usage && (!usage?.trim() || !description?.trim())) throw new Error(t('main:addonInvalid', { field: 'description / usage' }))
    return checkAddonManifest({ ...m, description, usage, caution, card })
  }

  update(id: string, patch: Partial<AddonManifest>) {
    const m = this.revise(this.manifest(id), patch)
    addonFiles(this.dir(id))
    const temp = path.join(this.data, 'staging', randomUUID())
    writeJson(temp, m)
    renameSync(temp, path.join(this.dir(id), ADDON_MANIFEST))
    this.entry(id).updatedAt = Date.now()
    this.saveState()
  }

  /** AI가 새 대화 번호를 주면 초안도 따라간다 */
  rekey(from: string, to: string): void {
    for (const draft of this.drafts()) if (draft.conversationId === from) writeJson(this.draftFile(draft.id), { ...draft, conversationId: to })
  }
  /** 초안이 고치려는 애드온 */
  draftTarget(draftId: string): string | undefined { return this.drafts().find(draft => draft.id === draftId)?.addonId }

  /** 저장한 애드온 id. 취소면 undefined */
  decide(draftId: string, mine: (conversationId: string) => boolean, save: boolean, patch?: Partial<AddonManifest>): string | undefined {
    return logOpSync('addons', save ? '초안 저장' : '초안 취소', () => {
      const file = this.draftFile(draftId)
      const draft = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Draft : undefined
      if (!draft || !mine(draft.conversationId)) throw new Error(t('main:addonDraftMissing'))
      if (save && draft.addonId && draft.baseRevision !== undefined && draft.baseRevision !== this.get(draft.addonId).revision)
        throw new Error(t('main:addonChanged'))
      const id = save ? this.write(patch ? this.revise(draft.manifest, patch) : draft.manifest, draft.files, draft.addonId) : undefined
      if (id && !draft.addonId && this.state.requests?.[draftId]) this.entry(id).request = this.state.requests[draftId]
      if (this.state.requests) delete this.state.requests[draftId]
      this.saveState()
      rmSync(file)
      return id
    })
  }

  /** 새 폴더를 다 만든 뒤 한 번에 바꾼다. 실패하면 원래 애드온이 그대로 남는다 */
  private write(manifest: AddonManifest, files: { path: string; content: string | Buffer }[], existing?: string, imported = false): string {
    const id = existing ?? randomUUID()
    const target = path.join(this.root, id)
    const old = existing ? this.dir(existing) : undefined
    const staging = path.join(this.data, 'staging', randomUUID())
    mkdirSync(staging, { recursive: true })
    try {
      const changed = new Set(files.map(file => file.path.toLowerCase()))
      const previous = old ? addonFiles(old) : []
      const present = new Set(previous)
      const tracked = new Set((this.state.entries[id]?.files ?? previous).filter(name => present.has(name) && !changed.has(name.toLowerCase())))
      for (const file of files) tracked.add(file.path)
      if (old) for (const file of previous) if (!changed.has(file.toLowerCase())) writeAddonFile(staging, file, readFileSync(addonFile(old, file)))
      for (const file of files) writeAddonFile(staging, file.path, file.content)
      writeFileSync(path.join(staging, ADDON_MANIFEST), JSON.stringify(manifest, null, 2))
      const names = new Set(addonFiles(staging))
      for (const file of [manifest.entry, ...manifest.uses.scripts]) if (file) {
        if (!names.has(file)) throw new Error(t('main:addonFileMissing', { file }))
        tracked.add(file)
      }
      // 출처 기록을 먼저 남긴다. 폴더만 생기고 기록이 빠져 처음 확인을 건너뛰는 일이 없게 한다
      const entry = this.entry(id, imported)
      entry.updatedAt = Date.now()
      if (!old) {
        entry.files = [...tracked]
        this.saveState()
      }
      const replaced = `${staging}-old`
      if (old) renameSync(old, replaced)
      try { renameSync(staging, target) }
      catch (e) { if (old) renameSync(replaced, old); throw e }
      if (old) entry.files = [...tracked] // 수정은 decide에서 초안 요청과 함께 저장한다.
      rmSync(replaced, { recursive: true, force: true })
    } finally { rmSync(staging, { recursive: true, force: true }) }
    return id
  }

  rename(id: string, name: unknown): void {
    logOpSync('addons', '이름 바꾸기', () => {
      const dir = this.dir(id), temporary = path.join(this.data, 'staging', `${randomUUID()}.json`)
      writeJson(temporary, { ...this.manifest(id), name: addonName(name) })
      renameSync(temporary, path.join(dir, ADDON_MANIFEST))
      this.entry(id).updatedAt = Date.now(); this.saveState()
    })
  }

  remove(id: string): void {
    logOpSync('addons', '삭제', () => {
      rmSync(this.dir(id), { recursive: true })
      rmSync(this.storageFile(id), { force: true })
      for (const draft of this.drafts()) if (draft.addonId === id) {
        rmSync(this.draftFile(draft.id))
        if (this.state.requests) delete this.state.requests[draft.id]
      }
      delete this.state.entries[id]
      this.saveState()
    })
  }

  /** 사용자가 본 내용(revision)이 그대로일 때만 허용으로 적는다 */
  approve(id: string, revision: string): void {
    const { addon, files } = this.snapshot(id)
    if (addon.revision !== revision) throw new Error(t('main:addonChanged'))
    const entry = this.entry(id)
    entry.files = [...files.keys()]
    entry.approved = revision
    this.saveState()
  }

  exportIn(id: string, dir: string) {
    const base = this.manifest(id).name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, '_$1')
    for (let n = 1; ; n++) {
      const file = path.join(dir, base + (n === 1 ? '' : ' (' + n + ')') + '.hanul-addon')
      if (existsSync(file)) continue
      try { this.exportTo(id, file, true); return }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    }
  }

  exportTo(id: string, file: string, exclusive = false): void {
    logOpSync('addons', '내보내기', () => {
      const { manifest, files: contents } = this.snapshot(id)
      const files = Array.from(contents, ([path, bytes]) => ({ path, data: bytes.toString('base64') }))
      writeFileSync(file, JSON.stringify({ hanulAddon: ADDON_FORMAT, manifest, files }), { flag: exclusive ? 'wx' : 'w' })
    })
  }

  importFrom(file: string): string {
    return logOpSync('addons', '가져오기', () => {
      let value: { hanulAddon?: unknown; manifest?: unknown; files?: unknown }
      try { value = JSON.parse(readFileSync(file, 'utf8')) as typeof value } catch { throw new Error(t('main:addonFormat')) }
      if (value?.hanulAddon !== ADDON_FORMAT || !Array.isArray(value.files)) throw new Error(t('main:addonFormat'))
      const files = value.files.map((item: { path?: unknown; data?: unknown } | null) => {
        if (typeof item?.data !== 'string') throw new Error(t('main:addonFormat'))
        return { path: addonPath(item.path), content: Buffer.from(item.data, 'base64') }
      })
      return this.write(checkAddonManifest(value.manifest), files, undefined, true)
    })
  }

  private storageFile(id: string): string { this.dirName(id); return path.join(this.data, 'storage', `${id}.json`) }
  private dirName(id: string): void { if (!ID.test(id)) throw new Error(t('main:addonMissing')) }
  private stored(id: string): [string, unknown][] {
    const file = this.storageFile(id)
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as [string, unknown][] : []
  }
  storageGet(id: string, key: string): unknown { return new Map(this.stored(id)).get(key) ?? null }
  storageSet(id: string, key: string, value: unknown): void {
    const values = new Map(this.stored(id))
    if (value === null || value === undefined) values.delete(key)
    else values.set(key, value)
    writeJson(this.storageFile(id), [...values])
  }

  /** 임시로 쓰던 즐겨찾기를 항목마다 한 번 옮긴다. 실패한 항목은 이유를 남기고 다음에 켤 때 다시 옮긴다(원본 표는 그대로 둔다) */
  moveFavorites(rows: OldFavorite[]): void {
    const moved = this.state.favoritesMoved ??= []
    const left = rows.filter(row => !moved.includes(row.id))
    if (!left.length) return
    logOpSync('addons', '즐겨찾기 옮기기', () => {
      for (const { id, title, form, content, skill } of left) {
        try {
          const kind = form === 'link' || form === 'file' ? form : 'prompt'
          this.write(checkAddonManifest({ name: title, kind, content, ...(kind === 'prompt' && skill ? { skill } : {}) }), [])
          moved.push(id)
          this.saveState()
        } catch (e) { log.warn('addons', `옮기지 못한 즐겨찾기 "${title}": ${errMsg(e)}`) }
      }
    })
  }
}
