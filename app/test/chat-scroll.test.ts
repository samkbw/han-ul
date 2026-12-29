import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'

const panel = readFileSync(new URL('../src/renderer/src/components/ChatPanel.tsx', import.meta.url), 'utf8')
const scrollHook = panel.slice(panel.indexOf('function sameTranscriptMessages('), panel.indexOf('  const latestButton = hasNewContent'))
const loadScrollHook = new Function(
  'useRef', 'useMemo', 'useLayoutEffect', 'useEffect', 'useState', 'ResizeObserver', 'CLAUDE_GLIDE_MS',
  `${stripTypeScriptTypes(scrollHook + 'return { followsLatest, scrollHandlers, claudeGlide }\n}')}\nreturn { resizeScrollBehavior, useTranscriptScroll }`
)

const { resizeScrollBehavior } = loadScrollHook()
const following = { followsLatest: true, codexJumping: false, prepending: false, gliding: false }

test('a resize corrects instantly while following and keeps a glide smooth', () => {
  assert.equal(resizeScrollBehavior(following), 'instant')
  assert.equal(resizeScrollBehavior({ ...following, gliding: true }), 'smooth')
})

test('a resize leaves reading, prepending and Codex jumps alone', () => {
  assert.equal(resizeScrollBehavior({ ...following, followsLatest: false }), null)
  assert.equal(resizeScrollBehavior({ ...following, prepending: true }), null)
  assert.equal(resizeScrollBehavior({ ...following, codexJumping: true }), null)
})

test('a height clamp without user input keeps following and restores the bottom when content grows', () => {
  const scrolls: { top: number; behavior: string }[] = []
  const body = {
    clientHeight: 400, scrollHeight: 1600, scrollTop: 1200,
    scrollTo(options: { top: number; behavior: string }) {
      scrolls.push(options)
      this.scrollTop = Math.min(options.top, this.scrollHeight - this.clientHeight)
    }
  }
  const content = {}
  const elements = [body, content]
  const observed: object[] = []
  const effects: (() => void)[] = []
  let resize!: (entries: { target: object }[]) => void
  class MockResizeObserver {
    constructor(callback: typeof resize) { resize = callback }
    observe(target: object) { observed.push(target) }
  }
  const { useTranscriptScroll } = loadScrollHook(
    (value: unknown) => ({ current: elements.shift() ?? value }),
    (calculate: () => unknown) => calculate(),
    (effect: () => void) => effects.push(effect),
    () => {}, (value: unknown) => [value, () => {}], MockResizeObserver, 2000
  )
  const { followsLatest, scrollHandlers, claudeGlide } = useTranscriptScroll('conversation', [], undefined, 'claude', true)
  effects.forEach(effect => effect())
  assert.deepEqual(observed, [body, content])
  scrolls.length = 0

  body.scrollHeight = 900
  body.scrollTop = 500
  resize([{ target: content }])
  body.scrollHeight = 1600
  scrollHandlers.onScroll({ currentTarget: body })
  assert.equal(followsLatest.current, true)
  assert.deepEqual(scrolls, [])

  resize([{ target: content }])
  assert.deepEqual(scrolls, [{ top: 1600, behavior: 'instant' }])
  assert.equal(body.scrollTop, 1200)

  claudeGlide.current = { scrollTop: body.scrollTop, startedAt: Date.now() }
  body.scrollHeight = 1700
  resize([{ target: content }])
  assert.deepEqual(scrolls.at(-1), { top: 1700, behavior: 'smooth' })

  claudeGlide.current = null
  scrollHandlers.onWheel({ deltaY: -1, currentTarget: body })
  body.scrollTop = 1000
  scrollHandlers.onScroll({ currentTarget: body })
  assert.equal(followsLatest.current, false)
  body.scrollHeight = 1800
  resize([{ target: content }])
  assert.equal(body.scrollTop, 1000)
  assert.equal(scrolls.length, 2)
})

test('a view with only cards opens at the top and starts following once a transcript exists', () => {
  const open = (conversationId: string | undefined, messages: object[] | null) => {
    const effects: (() => void)[] = []
    const { useTranscriptScroll } = loadScrollHook(
      (value: unknown) => ({ current: value }), (calculate: () => unknown) => calculate(),
      (effect: () => void) => effects.push(effect), () => {}, (value: unknown) => [value, () => {}], class {}, 2000
    )
    const { followsLatest } = useTranscriptScroll(conversationId, messages, undefined, 'claude', true)
    effects.forEach(effect => effect())
    return followsLatest.current
  }
  assert.equal(open(undefined, null), false)
  assert.equal(open(undefined, []), false)
  assert.equal(open(undefined, [{ id: 'sending', role: 'user', text: 'hi' }]), true)
  assert.equal(open('conversation', null), true)
})
