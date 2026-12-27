// AI가 브라우저 탭을 쓴다: 누르기·입력·키·스크롤·이동. 진짜 사용자 입력처럼 보내고(공식 DevTools 프로토콜), 커서는 화면(AiUseBar)이 쓰던 자리로 돌려놓는다.
import type { WebContents } from 'electron'
import { ISOLATED_WORLD, within } from './viewPage'
import { browserUrl, webUrl } from './url'

export const ACT_KINDS = ['click', 'type', 'press', 'scroll', 'go'] as const
export type ActKind = typeof ACT_KINDS[number]
export const isActKind = (value: unknown): value is ActKind => ACT_KINDS.includes(value as ActKind)
export type ActInput = { action: ActKind; ref?: unknown; text?: unknown; key?: unknown; direction?: unknown; url?: unknown }
type Limits = { local: boolean; check: () => void }
type Place = { error?: string; x: number; y: number; kind: 'select' | 'password' | 'file' | 'text' | 'other' }

const WAIT_MS = 8000
const NO_ANSWER = 'The page is not responding. If a dialog is open, the user must answer it.'
const KEYS: Record<string, [code: number, text?: string]> = {
  Enter: [13, '\r'], Tab: [9], Escape: [27], Backspace: [8], Delete: [46], Space: [32, ' '], ArrowLeft: [37], ArrowUp: [38], ArrowRight: [39], ArrowDown: [40],
  PageUp: [33], PageDown: [34], End: [35], Home: [36]
}
export const KEY_NAMES = Object.keys(KEYS)

/** 번호의 요소를 화면 가운데로 옮기고 누를 자리를 잰다 */
const locate = (ref: string) => `(() => {
  const el = globalThis.hanulRefs?.byId.get(${JSON.stringify(ref)})
  if (!el?.isConnected) return { error: 'No button or input with that ref is on the current page. Look again with view_browser text.' }
  if (el.disabled) return { error: 'This element is disabled.' }
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
  const r = el.getClientRects()[0]
  if (!r) return { error: 'This element is not visible.' }
  const x = r.x + r.width / 2, y = r.y + r.height / 2, hit = document.elementFromPoint(x, y)
  if (!hit || !(el.contains(hit) || hit.closest('label')?.control === el)) return { error: 'Another element covers this one. Check the screen.' }
  const type = el.matches('input') ? el.type : ''
  const kind = el.matches('select') ? 'select' : type === 'password' || type === 'file' ? type
    : el.matches('textarea') || el.isContentEditable || (type && !['button', 'submit', 'reset', 'checkbox', 'radio', 'image', 'range', 'color'].includes(type)) ? 'text' : 'other'
  return { x, y, kind }
})()`
const choose = (ref: string, option: string) => `(() => {
  const el = globalThis.hanulRefs.byId.get(${JSON.stringify(ref)}), want = ${JSON.stringify(option)}
  const found = [...el.options].find(o => o.label.trim() === want || o.value === want)
  if (!found) return 'Available options: ' + [...el.options].map(o => o.label.trim()).slice(0, 50).join(', ')
  el.value = found.value
  for (const name of ['input', 'change']) el.dispatchEvent(new Event(name, { bubbles: true }))
  return ''
})()`
/** 입력칸에 커서를 두고 있던 글을 모두 고른다(새 글로 바뀐다) */
const selectAll = (ref: string) => `(() => {
  const el = globalThis.hanulRefs.byId.get(${JSON.stringify(ref)})
  el.focus()
  if (el.select) el.select(); else getSelection().selectAllChildren(el)
  return document.activeElement === el || el.contains(document.activeElement)
})()`

export async function actPage(guest: WebContents, input: ActInput, limits: Limits): Promise<string> {
  const run = (code: string) => within(guest.executeJavaScriptInIsolatedWorld(ISOLATED_WORLD, [{ code }]), WAIT_MS, NO_ANSWER)
  const { action } = input
  if (action === 'go') {
    limits.check()
    if (input.url === 'back') guest.navigationHistory.goBack()
    else if (input.url === 'forward') guest.navigationHistory.goForward()
    else if (input.url === 'reload') guest.reload()
    else await guest.loadURL(browserUrl(webUrl(input.url))).catch(e => { if (!String(e).includes('ERR_ABORTED')) throw e })
    return 'Navigated.'
  }
  const ref = typeof input.ref === 'string' ? input.ref : ''
  const place = async () => {
    if (!ref) throw new Error('Provide ref, the number shown by view_browser text.')
    const found = await run(locate(ref)) as Place
    if (found.error) throw new Error(found.error)
    limits.check()
    return found
  }
  return devtools(guest, async send => {
    const click = async ({ x, y }: Place) => {
      const at = { x: x * guest.getZoomFactor(), y: y * guest.getZoomFactor(), button: 'left', clickCount: 1 }
      await send('Input.dispatchMouseEvent', { ...at, type: 'mouseMoved', button: 'none', clickCount: 0 })
      limits.check()
      await send('Input.dispatchMouseEvent', { ...at, type: 'mousePressed' })
      await send('Input.dispatchMouseEvent', { ...at, type: 'mouseReleased' })
    }
    if (action === 'click') {
      const target = await place()
      if (target.kind === 'file') throw new Error('Ask the user to choose the file.')
      if (target.kind === 'select') throw new Error('For a select box, use the type action with the option to choose.')
      await click(target)
      return 'Clicked.'
    }
    if (action === 'type') {
      if (typeof input.text !== 'string') throw new Error('Provide text to enter.')
      const target = await place()
      if (target.kind === 'select') {
        const problem = await run(choose(ref, input.text)) as string
        if (problem) throw new Error(problem)
        return 'Selected.'
      }
      if (target.kind === 'password' && !limits.local) throw new Error('Let the user enter the password.')
      if (target.kind === 'file' || target.kind === 'other') throw new Error('This element does not accept text.')
      await click(target)
      limits.check()
      if (!await run(selectAll(ref))) throw new Error('Could not focus the input.')
      limits.check()
      if (input.text) await send('Input.insertText', { text: input.text })
      else await press(send, 'Delete')
      return 'Text entered.'
    }
    if (action === 'press') {
      if (typeof input.key !== 'string' || !Object.hasOwn(KEYS, input.key)) throw new Error(`key must be one of ${KEY_NAMES.join(', ')}.`)
      limits.check()
      await press(send, input.key)
      return 'Key pressed.'
    }
    const { x, y, w, h } = await run('({ x: innerWidth / 2, y: innerHeight / 2, w: innerWidth, h: innerHeight })') as { x: number; y: number; w: number; h: number }
    limits.check()
    const at = ref ? await place() : { x: Math.min(x, w), y }
    if (!ref) await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: (input.direction === 'up' ? -0.8 : 0.8) * h })
    return 'Scrolled.'
  })
}

type Send = (method: string, params: Record<string, unknown>) => Promise<unknown>
async function press(send: Send, key: string): Promise<void> {
  const [code, text] = KEYS[key]
  const event = { key: key === 'Space' ? ' ' : key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }
  await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...event, ...(text ? { text } : {}) })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
}

/** 입력 중에는 DevTools의 페이지 포커스 에뮬레이션을 쓴다. */
async function devtools<T>(guest: WebContents, work: (send: Send) => Promise<T>): Promise<T> {
  const { debugger: port } = guest
  const attachedHere = !port.isAttached()
  if (attachedHere) port.attach('1.3')
  const send: Send = (method, params) => within(port.sendCommand(method, params), WAIT_MS, NO_ANSWER)
  try {
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    return await work(send)
  } finally {
    if (!guest.isDestroyed() && port.isAttached()) {
      if (attachedHere) port.detach()
      else await send('Emulation.setFocusEmulationEnabled', { enabled: false })
    }
  }
}
