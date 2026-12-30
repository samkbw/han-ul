// 애드온: 저장소·허용·화면·스크립트·MCP를 묶어 화면(IPC)과 AI 도구에 내준다.
import { answerHistory, initialRequest, validateProposal } from './history'
import { randomUUID } from 'node:crypto'
import type { AddonRunEvent, Message } from '../../shared/ipc-types'
import type { AddonManifest } from '../../shared/addons'
import { writeFile } from 'node:fs/promises'
import { clipboard, dialog, type BrowserWindow, type IpcMainInvokeEvent, type WebContents, type WebPreferences } from 'electron'
import {
  ADDON_EXPORT_EXTENSION, ADDON_INPUT_EVENT, addonRunsScripts, addonUseLines, type AddonInput, type AddonKind, type AddonRunResult
} from '../../shared/addons'
import { t } from '../../shared/i18n'
import type { ConfirmAsk } from '../confirm'
import { logOp, logOpSync } from '../log'
import type { AddonMcp } from './mcp'
import type { AddonPages, OpenedAddon } from './pages'
import type { AddonRepository } from './repository'
import { AddonScripts } from './scripts'

export interface AddonDeps {
  messages: (id: string) => Message[] | Promise<Message[]>
  repository: AddonRepository
  pages: AddonPages
  mcp: Pick<AddonMcp, 'call'>
  confirm: ConfirmAsk
  /** 허용을 묻는다. always면 '항상 허용' 버튼도 보여 주고, 누르면 설정을 켠다 */
  confirmRun: (options: Parameters<ConfirmAsk>[0], always: boolean) => Promise<'deny' | 'once' | 'always'>
  /** 부른 창(없으면 마지막에 쓴 창) */
  window: () => BrowserWindow | null
  createWindow: (title: string, webPreferences: WebPreferences) => BrowserWindow
  openLink: (url: string) => Promise<void>
  resolveConversation: (id: string) => string
  onRun: (event: Omit<AddonRunEvent, 'projectId'>) => void
  changed: () => void
}

const text = (value: unknown): string => {
  if (typeof value !== 'string' || !value) throw new Error(t('main:addonInvalid', { field: 'text' }))
  return value
}

export class Addons {
  private trials = new Map<string, { file: string; done: Promise<unknown> }>()
  private pages = new Map<string, Map<string, Message[]>>()
  private readonly scripts = new AddonScripts()
  private readonly windows = new Map<string, BrowserWindow>()
  private readonly asking = new Map<string, Promise<string | null>>()
  constructor(private deps: AddonDeps) {}

  private mine = (conversationId: string) => {
    const current = this.deps.resolveConversation(conversationId)
    return (id: string) => this.deps.resolveConversation(id) === current
  }

  // 화면(IPC)
  update(id: string, patch: Partial<AddonManifest>) { logOpSync('addons', '카드와 설명 저장', () => this.deps.repository.update(id, patch)); this.deps.changed() }
  order(ids: string[]) { logOpSync('addons', '순서 저장', () => this.deps.repository.order(ids)); this.deps.changed() }
  list() { return this.deps.repository.list() }
  proposals(conversationId: string) { return this.deps.repository.proposals(this.mine(conversationId)).map(item => {
    const trial = this.trials.get(item.id)
    return trial ? { ...item, testing: [trial.file] } : item
  }) }
  async decide(conversationId: string, draftId: string, save: boolean, patch?: Partial<AddonManifest>) {
    if (this.trials.has(draftId)) await this.stop(draftId)
    const target = save === true ? this.deps.repository.draftTarget(draftId) : undefined
    // 옛 내용으로 돌던 것을 끝낸 뒤 바꾼다. 가운데 탭은 바뀐 내용으로 스스로 다시 연다
    if (target) await this.scripts.stop(target)
    const id = this.deps.repository.decide(draftId, this.mine(conversationId), save === true, patch)
    if (target) this.closeViews(target)
    this.deps.changed()
    const saved = id && this.deps.repository.get(id)
    if (saved && saved.kind === 'page') return { id: saved.id, name: saved.name }
  }
  rename(id: string, name: string): void { this.deps.repository.rename(id, name); this.deps.changed() }
  async remove(id: string): Promise<void> {
    await this.scripts.stop(id)
    this.deps.repository.remove(id)
    this.closeViews(id)
    this.deps.changed()
  }
  private closeViews(id: string): void {
    this.deps.pages.revoke(id)
    this.windows.get(id)?.close()
  }
  rekey(from: string, to: string): void { this.deps.repository.rekey(from, to) }
  async export(id: string): Promise<boolean> {
    const { name } = this.deps.repository.get(id)
    const file = await this.saveDialog(`${name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')}.${ADDON_EXPORT_EXTENSION}`, [{ name: t('main:addon'), extensions: [ADDON_EXPORT_EXTENSION] }])
    if (!file) return false
    this.deps.repository.exportTo(id, file)
    return true
  }
  exportMany(ids: string[]) { return logOp('addons', '여러 개 내보내기', () => this.exportSelection(ids)) }
  private async exportSelection(ids: string[]) {
    if (!Array.isArray(ids)) throw new Error(t('main:addonChanged'))
    const items = ids.map(id => this.deps.repository.get(id))
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory'] }
    const win = this.deps.window()
    const { filePaths: [dir] } = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
    if (!dir) return false
    for (const { id } of items) this.deps.repository.exportIn(id, dir)
    return true
  }
  import() { return logOp('addons', '여러 개 가져오기', () => this.importSelection()) }
  private async importSelection(): Promise<boolean> {
    const win = this.deps.window()
    const options: Electron.OpenDialogOptions = { properties: ['openFile', 'multiSelections'], filters: [{ name: t('main:addon'), extensions: [ADDON_EXPORT_EXTENSION] }] }
    const { canceled, filePaths } = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options))
    if (canceled || !filePaths.length) return false
    try { for (const file of filePaths) this.deps.repository.importFrom(file) } finally { this.deps.changed() }
    return true
  }

  /** 허용이 필요하면 무엇을 쓰는지 보여 주고 묻는다. 같은 애드온을 동시에 열어도 한 번만 묻는다 */
  async allow(id: string): Promise<boolean> {
    return (await this.allowedRevision(id)) !== null
  }
  private allowedRevision(id: string): Promise<string | null> {
    const asking = this.asking.get(id)
    if (asking) return asking
    const work = this.ask(id).finally(() => this.asking.delete(id))
    this.asking.set(id, work)
    return work
  }
  private async ask(id: string): Promise<string | null> {
    const { repository } = this.deps
    const addon = repository.get(id)
    if (!addon.needsApproval) return addon.revision
    const lines = addonUseLines(addon)
    const answer = await this.deps.confirmRun({
      title: t('main:addonAllowTitle', { name: addon.name }),
      message: addonRunsScripts(addon) ? t('main:addonAllowScript') : t('main:addonAllowMessage'),
      details: lines.length ? lines : [t('main:addonUsesNothing')],
      confirmLabel: t('main:addonAllow')
    }, !addon.imported)
    if (answer === 'deny') return null
    if (answer === 'once') {
      repository.approve(id, addon.revision)
      this.deps.changed()
    }
    return addon.revision
  }

  private async approved(id: string, kind: AddonKind): Promise<OpenedAddon | null> {
    const revision = await this.allowedRevision(id)
    if (revision === null) return null
    const opened = this.deps.repository.approved(id)
    if (opened.addon.revision !== revision || opened.addon.kind !== kind) throw new Error(t('main:addonChanged'))
    return opened
  }
  async openPage(id: string): Promise<{ url: string; partition: string } | null> {
    const opened = await this.approved(id, 'page')
    return opened && { url: this.deps.pages.open(opened), partition: this.deps.pages.partition(id) }
  }
  async openWindow(id: string): Promise<boolean> {
    const opener = this.deps.window()?.webContents
    if (!opener) throw new Error(t('main:windowClosed'))
    const page = await this.openPage(id)
    if (!page) return false
    const existing = this.windows.get(id)
    if (existing && !existing.isDestroyed()) {
      if (this.deps.pages.rehost(existing.webContents, opener)) { existing.show(); existing.focus(); return true }
      existing.close()
    }
    return logOp('addons', `새 창 ${id}`, async () => {
      const win = this.deps.createWindow(this.deps.repository.get(id).name, this.deps.pages.webPreferences(id))
      this.windows.set(id, win)
      win.once('closed', () => { if (this.windows.get(id) === win) this.windows.delete(id) })
      this.deps.pages.guard(win.webContents, opener)
      await win.loadURL(page.url)
      return true
    })
  }
  async run(id: string, input?: unknown, cid?: string): Promise<AddonRunResult | null> {
    const opened = await this.approved(id, 'script')
    return opened && this.execute(cid, id, opened.addon.name, this.deps.repository.dir(id), opened.addon.entry!, input)
  }
  private async execute(cid: string | undefined, id: string, name: string, dir: string, file: string, input: unknown) {
    if (!cid) return this.scripts.run(id, dir, file, input)
    const event = { conversationId: cid, runId: randomUUID(), id, name }
    let started = false
    try {
      const result = await this.scripts.run(id, dir, file, input, () => {
        started = true
        this.deps.onRun?.(event)
      })
      if (started) this.deps.onRun?.({ ...event, result })
      return result
    } catch (error) {
      if (started) this.deps.onRun?.({ ...event, result: { output: '', error: String(error), exitCode: null, stopped: false } })
      throw error
    }
  }
  async stop(id: string): Promise<void> {
    const trial = this.trials.get(id)
    await this.scripts.stop(id)
    if (trial) await Promise.allSettled([trial.done])
  }

  /** 턴이 끝나면 AI가 다 읽지 않은 대화 기록 페이지를 비운다 */
  turnFinished(conversationId: string): void { this.pages.delete(conversationId) }

  // AI 도구
  readonly tools = {
    read_addon_history: async (cid: string, { answerId, offset = 0 }: { answerId: string; offset?: number }) => {
      const conversation = this.deps.resolveConversation(cid)
      const messages = offset ? this.pages.get(conversation)?.get(answerId) ?? [] : await this.deps.messages(conversation)
      const page = answerHistory(messages, answerId, offset)
      if (page.next) {
        const pages = this.pages.get(conversation) ?? new Map<string, Message[]>()
        this.pages.set(conversation, pages.set(answerId, messages.slice(0, messages.findIndex(m => m.id === answerId) + 1)))
      } else this.pages.get(conversation)?.delete(answerId)
      return page
    },
    test_addon: (cid: string, args: { id: string; input?: unknown; file?: string }) => logOp('addons', '초안 시험', async () => {
      const trial = this.deps.repository.trial(args.id, this.mine(cid), args.file)
      if (trial.needsApproval && await this.deps.confirmRun({ title: t('main:addonAllowTitle', { name: trial.manifest.name }),
        message: t('main:addonAllowScript'), details: [trial.script, ...addonUseLines(trial.manifest)], confirmLabel: t('main:addonAllow') }, !trial.imported) === 'deny')
        throw new Error('Trial declined')
      if (this.trials.has(args.id)) throw new Error(t('workspace:addon_testing'))
      const temp = trial.prepare()
      let success = false
      const done = this.execute(cid, args.id, trial.manifest.name, temp.dir, trial.script, args.input).then(result => {
        success = !result.stopped && result.exitCode === 0
        return result
      }).finally(() => {
        this.trials.delete(args.id)
        try { temp.clean(); trial.record(success) } finally { this.deps.changed() }
      })
      this.trials.set(args.id, { file: trial.script, done })
      this.deps.changed()
      return done
    }),
    create_addon: async (conversationId: string, args: Record<string, unknown>) => {
      validateProposal(args)
      const request = args.id === undefined ? initialRequest(await this.deps.messages(this.deps.resolveConversation(conversationId)), args.request) : undefined
      const id = this.deps.repository.propose(conversationId, args, request)
      this.deps.changed()
      const untested = this.deps.repository.draftScripts(id)
      return { id, proposed: true, message: 'The draft is shown in a confirmation card. Nothing is saved until the user confirms.' +
        (untested.length ? ` Not tested yet: ${untested.join(', ')}. Call test_addon with this id now for each script that only reads, then check its output. Leave scripts that change files or send data untested and tell the user.` : '') }
    },
    list_addons: () => {
      const { items, broken } = this.list()
      return { items: items.map(({ id, name, description, kind, uses }) => ({ id, name, description, kind, uses })), broken }
    },
    read_addon: (_conversationId: string, args: { id: string }) => this.deps.repository.read(args.id),
    run_addon: async (conversationId: string, args: { id: string; input?: unknown }) => {
      const result = await this.run(args.id, args.input, conversationId)
      if (!result) throw new Error('The user did not allow this add-on to run.')
      return result
    }
  }

  // 애드온 화면의 window.hanul
  async call(event: IpcMainInvokeEvent, method: unknown, args: unknown): Promise<unknown> {
    const { addon, host } = this.deps.pages.caller(event)
    const [first, second, third] = Array.isArray(args) ? args as unknown[] : []
    const { id, name, uses } = addon
    const refuse = () => { throw new Error(t('main:addonNotDeclared', { method: String(method) })) }
    switch (method) {
      case 'insertText': return this.input(host, { addonId: id, text: text(first), send: false })
      case 'sendToAI': return uses.sendToAI ? this.input(host, { addonId: id, text: text(first), send: true }) : refuse()
      case 'copy': return clipboard.writeText(text(first))
      case 'saveFile': {
        if (typeof second !== 'string' && !(second instanceof Uint8Array)) throw new Error(t('main:addonInvalid', { field: 'data' }))
        const file = await this.saveDialog(text(first).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_'))
        if (file) await writeFile(file, second)
        return !!file
      }
      case 'openLink': {
        const url = text(first)
        // 주소에 값을 실어 보낼 수 있으므로 적어 두지 않은 곳은 그때마다 묻는다
        const known = URL.canParse(url) && uses.web.includes(new URL(url).origin)
        if (!known && !await this.deps.confirm({ title: t('main:addonOpenLink', { name }), details: [url] })) return false
        await this.deps.openLink(url)
        return true
      }
      case 'callTool': return uses.mcp.some(item => item.server === first && item.tool === second)
        ? this.deps.mcp.call(first as string, second as string, third) : refuse()
      case 'runScript': return uses.scripts.includes(first as string) ? this.runDeclared(id, addon.revision, first as string, second) : refuse()
      case 'storageGet': return this.deps.repository.storageGet(id, text(first))
      case 'storageSet': return this.deps.repository.storageSet(id, text(first), second)
      default: return refuse()
    }
  }

  /** 스크립트는 디스크의 파일을 실행하므로 이 화면을 허용한 때의 내용 그대로인지 본다 */
  private runDeclared(id: string, revision: string, file: string, input: unknown): Promise<AddonRunResult> {
    if (this.deps.repository.approved(id).addon.revision !== revision) throw new Error(t('main:addonNotOpen'))
    return this.scripts.run(id, this.deps.repository.dir(id), file, input)
  }
  private input(host: WebContents, input: AddonInput): void {
    if (host.isDestroyed()) throw new Error(t('main:windowClosed'))
    host.send(ADDON_INPUT_EVENT, input)
  }
  private async saveDialog(defaultPath: string, filters?: Electron.FileFilter[]): Promise<string | undefined> {
    const win = this.deps.window()
    const options: Electron.SaveDialogOptions = { defaultPath, filters }
    const { canceled, filePath } = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
    return canceled ? undefined : filePath
  }
}
