import type { BrowserWindow } from 'electron'
import { log } from '../log'

const INTERVAL_MS = 50
let nextTrace = 0

/** 창 생성부터 첫 표시까지 메인 이벤트 루프의 실제 스케줄링 지연을 기록한다. */
export function traceUpdateWindow(view: string, requestedAt = performance.now()) {
  const id = ++nextTrace
  const label = `${view} #${id}`
  let lastTick = performance.now()
  let maxLag = 0
  let finished = false
  let shown = false
  let loaded = false
  let timer: ReturnType<typeof setInterval> | undefined
  const elapsed = (now: number) => Math.round(now - requestedAt)
  const sample = (now: number) => {
    maxLag = Math.max(maxLag, now - lastTick - INTERVAL_MS)
  }
  const mark = (stage: string) => {
    const now = performance.now()
    sample(now)
    log.info('update-window-timing', `${label} ${stage} +${elapsed(now)}ms main-loop-max=${Math.round(maxLag)}ms`)
  }
  log.info('update-window-timing', `${label} request +0ms at=${new Date(performance.timeOrigin + requestedAt).toISOString()}`)
  setImmediate(() => {
    if (!finished) mark('first-setImmediate')
  })

  const finish = (reason: string) => {
    if (finished) return
    finished = true
    clearInterval(timer)
    mark(reason)
  }
  const attach = (win: BrowserWindow) => {
    mark('created')
    timer = setInterval(() => {
      const now = performance.now()
      const lag = now - lastTick - INTERVAL_MS
      sample(now)
      lastTick = now
      if (lag >= 100) log.info('update-window-timing', `${label} main-loop-delay ${Math.round(lag)}ms +${elapsed(now)}ms`)
    }, INTERVAL_MS)
    timer.unref()
    win.webContents.once('did-start-loading', () => mark('did-start-loading'))
    win.webContents.once('dom-ready', () => mark('dom-ready'))
    win.webContents.once('did-finish-load', () => {
      mark('did-finish-load')
      // Chromium's navigation timestamps distinguish renderer startup from its document load.
      void win.webContents.executeJavaScript(`JSON.stringify({timeOrigin: performance.timeOrigin, navigation: performance.getEntriesByType('navigation')[0]?.toJSON()})`)
        .then((value: string) => log.info('update-window-timing', `${label} renderer-navigation ${value}`))
        .catch(error => log.debug('update-window-timing', `${label} renderer-navigation unavailable: ${String(error)}`))
      loaded = true
      if (shown) finish('complete')
    })
    win.once('ready-to-show', () => mark('ready-to-show'))
    win.once('show', () => {
      mark('visible')
      shown = true
      if (loaded) finish('complete')
    })
    win.once('closed', () => finish('closed'))
  }
  return { mark, attach, finish }
}
