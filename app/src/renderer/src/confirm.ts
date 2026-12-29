// 공용 확인 팝업 요청 창구: confirmDialog()로 묻고, 앱 루트의 ConfirmDialog가 하나씩 보여 준다
export interface ConfirmOptions {
  title: string
  message?: string
  details?: string[]
  confirmLabel?: string
  cancelLabel?: string
  /** 있으면 '항상' 버튼을 더한다(confirmChoice) */
  alwaysLabel?: string
  danger?: boolean
  defaultFocus?: 'cancel' | 'confirm'
}
export interface ConfirmRequest extends ConfirmOptions { id: number; resolve: (ok: boolean, always?: boolean) => void }

type Listener = (current: ConfirmRequest | null) => void
const queue: ConfirmRequest[] = []
const listeners = new Set<Listener>()
let nextId = 1

const emit = (): void => { for (const l of listeners) l(queue[0] ?? null) }

export const confirmDialog = async (options: ConfirmOptions): Promise<boolean> => (await confirmChoice(options)).ok

export function confirmChoice(options: ConfirmOptions): Promise<{ ok: boolean; always: boolean }> {
  return new Promise(resolve => {
    const request: ConfirmRequest = { ...options, id: nextId++, resolve: (ok, always = false) => resolve({ ok, always }) }
    console.info(`[확인] 열림 "${options.title}"`)
    queue.push(request)
    if (queue[0] === request) emit()
    // 팝업이 마운트되지 않았으면 영영 기다리지 않게 취소로 처리
    if (!listeners.size) answerConfirm(request.id, false)
  })
}

export function answerConfirm(id: number, ok: boolean, always = false): void {
  const index = queue.findIndex(r => r.id === id)
  if (index < 0) return
  const [request] = queue.splice(index, 1)
  console.info(`[확인] ${ok ? '확인' : '취소'} "${request.title}"`)
  request.resolve(ok, always)
  if (index === 0) emit()
}

export function subscribeConfirm(listener: Listener): () => void {
  listeners.add(listener)
  listener(queue[0] ?? null)
  return () => { listeners.delete(listener) }
}
