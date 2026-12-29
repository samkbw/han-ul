// 본체 확인 요청: 현재 창 화면의 한울 확인 팝업으로 묻고 답을 기다린다. 창이 없거나 닫히거나 시간이 지나면 취소
import { randomUUID } from 'node:crypto'
import { CONFIRM_EVENT, type ConfirmPopup } from '../shared/ipc-types'
import type { SiteAnswer } from './browser/siteAccess'
import { log } from './log'

export type ConfirmWindow = {
  isDestroyed(): boolean
  webContents: { send(channel: string, payload: ConfirmPopup): void }
  once(event: 'closed', listener: () => void): unknown
  removeListener(event: 'closed', listener: () => void): unknown
}
export type ConfirmAsk = (options: Omit<ConfirmPopup, 'id'>) => Promise<boolean>

export function createMainConfirm(getWindow: () => ConfirmWindow | null | undefined, timeoutMs = 10 * 60_000) {
  const pending = new Map<string, (ok: boolean, always: boolean) => void>()

  const request = (win: ConfirmWindow | null | undefined, options: Omit<ConfirmPopup, 'id'>) => new Promise<SiteAnswer>(resolve => {
    if (!win || win.isDestroyed()) { log.warn('confirm', `창이 없어 취소 "${options.title}"`); resolve('deny'); return }
    const id = randomUUID(), started = Date.now()
    const finish = (ok: boolean, reason: string, always = false): void => {
      if (!pending.delete(id)) return
      clearTimeout(timer)
      win.removeListener('closed', onClosed)
      log.info('confirm', `${ok ? '확인' : '취소'}(${reason}) "${options.title}" ${Date.now() - started}ms`)
      resolve(!ok ? 'deny' : always ? 'always' : 'once')
    }
    const onClosed = (): void => finish(false, '창 닫힘')
    const timer = setTimeout(() => finish(false, '시간 초과'), timeoutMs)
    pending.set(id, (ok, always) => finish(ok, '답', always))
    win.once('closed', onClosed)
    log.info('confirm', `요청 "${options.title}" ${id}`)
    try { win.webContents.send(CONFIRM_EVENT, { ...options, id }) } catch (e) { log.warn('confirm', `요청 보내기 실패 ${String(e)}`); finish(false, '보내기 실패') }
  })

  const ask: ConfirmAsk = async options => await request(getWindow(), options) !== 'deny'
  /** 정한 창에 이번만·항상·거부로 묻는다 */
  const choose = (win: ConfirmWindow | null | undefined, options: Omit<ConfirmPopup, 'id'>) => request(win, options)

  const answer = (id: string, ok: boolean, always = false): void => {
    const done = pending.get(id)
    if (!done) { log.warn('confirm', `모르는 답 ${id}`); return }
    done(ok === true, always === true)
  }
  return { ask, choose, answer }
}
