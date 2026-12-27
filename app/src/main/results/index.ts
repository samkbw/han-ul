import { t } from '../../shared/i18n'
// 결과 파일 카드의 열기·다른 곳에 저장·폴더에서 보기. 이 대화의 화면에 보이는 결과 파일(공식 기록의 리드 변경 + 맡긴 일의 변경)만 다룬다.
import { existsSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { presentationFiles, sentImageType } from '../../shared/sentFiles'
import path from 'node:path'
import type { ResultFile } from '../../shared/ipc-types'
import { logOp } from '../log'
import { resolveInside } from '../projects/paths'

export interface ResultDeps {
  /** shell.openPath: 실패하면 오류 문구, 성공하면 '' */
  openPath(file: string): Promise<string>
  showItem(file: string): void
  /** 저장 창. 취소하면 null */
  saveDialog(defaultPath: string): Promise<string | null>
  copyFile(from: string, to: string): Promise<void>
}

export class ResultFiles {
  /** cwdOf: 대화의 프로젝트 폴더(열린 대화만, Conversations). listed: 이 대화의 화면 메시지에 붙은 결과 파일(Conversations.resultFiles) */
  constructor(private cwdOf: (conversationId: string) => string | undefined, private deps: ResultDeps, private listed: (conversationId: string) => ResultFile[]) {}
  private resolve(conversationId: string, file: unknown): string {
    if (typeof file !== 'string' || !file) throw new Error(t('ai:chooseFile'))
    const cwd = this.cwdOf(conversationId)
    if (!cwd) throw new Error(t('ai:chatMissing'))
    if (!this.listed(conversationId).some(f => f.path === file && f.change !== 'delete')) throw new Error(t('ai:wrongResult'))
    const abs = path.resolve(cwd, file)
    if (!existsSync(abs) || !statSync(abs).isFile()) throw new Error(t('ai:fileMissing'))
    return abs
  }
  sentFile(conversationId: string, files: ReturnType<typeof presentationFiles>, file: string, action: 'image' | 'open' | 'show'): Promise<string | undefined> {
    return logOp('results', `sent file ${action} ${file}`, async () => {
      const cwd = this.cwdOf(conversationId)
      if (!cwd || !files?.paths.includes(file)) throw new Error(t('ai:wrongAttachment'))
      const absolute = path.resolve(cwd, file)
      const isLocal = (value: string) => process.platform !== 'win32' || /^[a-z]:[\\/][^:]*$/i.test(value)
      if (!isLocal(absolute)) throw new Error(t('ai:localOnly'))
      const resolved = resolveInside(cwd, file, true)
      if (!isLocal(resolved) || !statSync(resolved).isFile()) throw new Error(t('ai:localOnly'))
      if (action === 'show') { this.deps.showItem(resolved); return }
      if (action === 'open') {
        const error = await this.deps.openPath(resolved)
        if (error) throw new Error(t('ai:openFailed', { error: error }))
        return
      }
      const mime = sentImageType(file)
      if (action !== 'image' || !files.inline || !mime) return
      const handle = await open(resolved, 'r')
      try {
        const { size } = await handle.stat()
        if (!size || size > 20 * 1024 * 1024) return
        const buffer = Buffer.alloc(size)
        const { bytesRead } = await handle.read(buffer)
        return `data:${mime};base64,${buffer.subarray(0, bytesRead).toString('base64')}`
      } finally {
        await handle.close()
      }
    })
  }
  open(conversationId: string, file: string): Promise<void> {
    return logOp('results', `open ${file}`, async () => {
      const error = await this.deps.openPath(this.resolve(conversationId, file))
      if (error) throw new Error(t('ai:openFailed', { error: error }))
    })
  }
  show(conversationId: string, file: string): Promise<void> {
    return logOp('results', `show ${file}`, () => this.deps.showItem(this.resolve(conversationId, file)))
  }
  saveAs(conversationId: string, file: string): Promise<boolean> {
    return logOp('results', `save as ${file}`, async () => {
      const abs = this.resolve(conversationId, file)
      const project = this.cwdOf(conversationId)
      const folder = project && existsSync(project) && statSync(project).isDirectory() ? project : path.dirname(abs)
      const target = await this.deps.saveDialog(path.join(folder, path.basename(abs)))
      if (!target) return false
      await this.deps.copyFile(abs, target)
      return true
    })
  }
}
