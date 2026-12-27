import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import type { Message } from '../src/shared/ipc-types'

const panel = readFileSync(new URL('../src/renderer/src/components/ChatPanel.tsx', import.meta.url), 'utf8')
const scrollHook = panel.slice(panel.indexOf('function sameTranscriptMessages('), panel.indexOf('  const latestButton = hasNewContent'))

function mockTranscript() {
  type ScrollToOptions = { top: number; behavior: 'instant' | 'smooth' }
  const scrolls: ScrollToOptions[] = []
  let scrollHeight = 1000
  let heightReads = 0
  const body = {
    clientHeight: 400, scrollTop: 600,
    get scrollHeight() { heightReads++; return scrollHeight },
    set scrollHeight(height: number) { scrollHeight = height },
    firstElementChild: null as null | { classList: { contains: () => boolean }; getBoundingClientRect: () => { top: number; bottom: number } },
    getBoundingClientRect() { return { top: 0 } },
    contains(row: unknown) { return row === this.firstElementChild },
    scrollTo(options: ScrollToOptions) {
      scrolls.push(options)
      this.scrollTop = Math.min(options.top, scrollHeight - this.clientHeight)
    }
  }
  const refs: { current: unknown }[] = [{ current: body }]
  type Effect = () => void | (() => void)
  const effects: { deps: unknown[]; cleanup: ReturnType<Effect> }[] = []
  const pending: (() => void)[] = []
  let refIndex = 0
  let effectIndex = 0
  let stateIndex = 0
  const states: unknown[] = []
  let onResize: (() => void) | undefined
  const useRef = (value: unknown) => refs[refIndex++] ??= { current: value }
  const useState = (value: unknown) => {
    const index = stateIndex++
    if (index >= states.length) states[index] = value
    return [states[index], (next: unknown) => { states[index] = next }]
  }
  const useLayoutEffect = (effect: Effect, deps: unknown[]) => {
    const index = effectIndex++
    const old = effects[index]
    if (old && deps.every((value, i) => Object.is(value, old.deps[i]))) return
    pending.push(() => {
      old?.cleanup?.()
      effects[index] = { deps, cleanup: effect() }
    })
  }
  class MockResizeObserver {
    constructor(callback: () => void) { onResize = callback }
    observe() {}
    disconnect() { onResize = undefined }
  }
  const js = stripTypeScriptTypes(scrollHook + 'return { scrollHandlers, claudeGlide, historyStart }\n}')
  const useTranscriptScroll = new Function(
    'useRef', 'useMemo', 'useLayoutEffect', 'useEffect', 'useState', 'ResizeObserver', 'CLAUDE_GLIDE_MS',
    js + '\nreturn useTranscriptScroll'
  )(useRef, (calculate: () => unknown) => calculate(), useLayoutEffect, () => {}, useState,
    MockResizeObserver, 2000)
  function render(messages: Message[], visible = true, jumpIndex?: number, commit?: () => void) {
    refIndex = effectIndex = stateIndex = 0
    const result = useTranscriptScroll('conversation', messages, undefined, 'claude', visible, undefined, undefined, undefined, undefined, jumpIndex)
    commit?.()
    pending.splice(0).forEach(run => run())
    return result
  }
  return {
    body, scrolls, render,
    get hasNewContent() { return states[0] },
    resize(height: number) {
      heightReads = 0
      body.clientHeight = height
      onResize?.()
      return heightReads
    }
  }
}

const message = (id: string, text: string): Message =>
  ({ id, role: 'lead', kind: null, text, provider: 'claude', accountId: null, createdAt: 1 })

test('viewport height changes follow the bottom instantly and preserve reading position', () => {
  const { body, scrolls, render, resize } = mockTranscript()
  const messages = [message('answer', 'Hello')]
  const { scrollHandlers, claudeGlide } = render(messages)
  scrolls.length = 0

  assert.equal(resize(320), 1)
  assert.deepEqual(scrolls, [{ top: 1000, behavior: 'instant' }])
  assert.equal(body.scrollTop, 680)

  assert.equal(resize(320), 0)
  assert.equal(scrolls.length, 1)

  claudeGlide.current = { scrollTop: body.scrollTop, startedAt: Date.now() }
  assert.equal(resize(300), 1)
  assert.equal(scrolls.length, 2)
  assert.deepEqual(scrolls[1], { top: 1000, behavior: 'smooth' })
  claudeGlide.current = null

  body.scrollTop = 300
  scrollHandlers.onWheel({ deltaY: -1, currentTarget: body })
  scrollHandlers.onScroll({ currentTarget: body })
  claudeGlide.current = { scrollTop: body.scrollTop, startedAt: Date.now() }
  assert.equal(resize(240), 0)
  assert.equal(body.scrollTop, 300)
  assert.equal(scrolls.length, 2)
  claudeGlide.current = null

  render(messages, false)
  resize(180)
  assert.equal(scrolls.length, 2)
})

test('an unchanged refresh does not scroll, while an earlier row edit or removal does', () => {
  const { scrolls, render } = mockTranscript()
  const messages = [message('earlier', 'First'), message('latest', 'Second')]
  render(messages)
  scrolls.length = 0
  render(structuredClone(messages))
  assert.equal(scrolls.length, 0)

  render([{ ...messages[0], elapsedMs: 1000 }, messages[1]])
  render([messages[1]])
  assert.deepEqual(scrolls.map(({ behavior }) => behavior), ['instant', 'instant'])
})

test('messages received behind a worker tab still show the latest button on return', () => {
  const transcript = mockTranscript()
  const { body, scrolls, render } = transcript
  const messages = [message('first', 'Hello')]
  const { scrollHandlers } = render(messages)
  scrolls.length = 0
  body.scrollTop = 300
  scrollHandlers.onWheel({ deltaY: -1, currentTarget: body })
  scrollHandlers.onScroll({ currentTarget: body })

  render(messages, false)
  const updated = [...messages, message('second', 'New reply')]
  render(updated, false)
  render(updated)
  assert.equal(transcript.hasNewContent, true)
  assert.equal(body.scrollTop, 300)
  assert.equal(scrolls.length, 0)
})

test('long history mounts the latest page and prepends older rows without shifting the visible row', () => {
  const { body, render } = mockTranscript()
  const messages = Array.from({ length: 5209 }, (_, index) => message(String(index), 'Hello'))
  const first = render(messages)
  assert.equal(first.historyStart, 5009)

  let rowTop = 130
  body.firstElementChild = {
    classList: { contains: () => false },
    getBoundingClientRect: () => ({ top: rowTop - body.scrollTop, bottom: rowTop - body.scrollTop + 30 })
  }
  first.scrollHandlers.onWheel({ deltaY: -1, currentTarget: body })
  body.scrollTop = 120
  first.scrollHandlers.onScroll({ currentTarget: body })
  const older = render(messages, true, undefined, () => {
    rowTop += 2000
    body.scrollHeight += 2100
  })
  assert.equal(older.historyStart, 4809)
  assert.equal(body.scrollTop, 2120)
  const updated = [...messages, message('new', 'New')]
  const reading = render(updated)
  assert.equal(reading.historyStart, 4809)
  reading.scrollHandlers.onWheel({ deltaY: 1, currentTarget: body })
  body.scrollTop = body.scrollHeight - body.clientHeight
  reading.scrollHandlers.onScroll({ currentTarget: body })
  assert.equal(render(updated).historyStart, 5010)
})

test('jumping to an older dispatch expands the range and leaves the target mounted', () => {
  const { render } = mockTranscript()
  const messages = Array.from({ length: 520 }, (_, index) => message(String(index), 'Hello'))
  assert.equal(render(messages).historyStart, 320)
  assert.equal(render(messages, true, 10).historyStart, 10)
  assert.equal(render(messages).historyStart, 10)
})
