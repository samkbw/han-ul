import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const read = (file: string) => readFileSync(path.join(import.meta.dirname, '..', file), 'utf8')

test('chat motion follows the official extensions', () => {
  const panel = read('src/renderer/src/components/ChatPanel.tsx')
  const css = read('src/renderer/src/styles.css')
  // Claude: keep the send glide intact and check for a remaining gap on scrollend.
  assert.match(panel, /CLAUDE_GLIDE_MS = 2000/)
  assert.match(panel, /behavior: 'smooth'/)
  assert.match(panel, /<div className="chat-body"[^>]*\{\.\.\.scrollHandlers\}/)
  assert.match(panel, /onScrollEnd:[\s\S]+?gap >= CLAUDE_GLIDE_GAP && Date\.now\(\) - glide\.startedAt < CLAUDE_GLIDE_MS/)
  assert.match(panel, /document\.documentElement\.dataset\.motion === 'reduce'/)
  // Codex: 260ms ease-out cubic jump, instant within 24px
  assert.match(panel, /CODEX_JUMP_MS = 260/)
  assert.match(panel, /distance <= 24/)
  // No message entrance replay; Codex final answer only on live turn end
  assert.doesNotMatch(panel, /chat-message[^`"]*msg-in/)
  assert.match(panel, /answer-in/)
  assert.match(css, /\.chat-message\.answer-in \{ animation: answer-in \.15s ease-out; \}/)
  assert.match(css, /@keyframes answer-in \{ from \{ opacity: \.25; \} \}/)
})
