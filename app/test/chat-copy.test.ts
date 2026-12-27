import './helpers/i18n'
import { t } from '../src/shared/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const component = (name: string) => readFileSync(new URL(`../src/renderer/src/components/${name}.tsx`, import.meta.url), 'utf8')

test('chat copies the original message, fenced code or Bash command using the shared button', () => {
  const panel = component('ChatPanel')
  const markdown = component('MarkdownReply')
  const activity = component('ChatActivity')
  const button = component('CopyButton')
  const css = readFileSync(new URL('../src/renderer/src/styles.css', import.meta.url), 'utf8')

  assert.match(panel, /provider === 'codex' && message\.text\.trim\(\) && <div className="chat-copy-actions codex">\s*<CopyButton text={userReply\?\.text \?\? message\.text} label=\{t\('chat:copyMessage'\)\} copiedLabel=\{t\('chat:copied'\)\}/)
  assert.match(panel, /isClaudeCommandOutput = provider === 'claude' &&\s*\(message\.id\.endsWith\(':local-command'\) \|\| message\.sourceIds\?\.some\(id => id\.endsWith\(':local-command'\)\)\)/)
  assert.match(panel, /isClaudeCommandOutput \? t\('chat:copyMessage'\) : t\('chat:copyReply'\)/)
  assert.match(panel, /canCopyResponse &&[\s\S]*?<CopyButton text={message\.text} label={responseCopyLabel}/)
  assert.match(markdown, /pre: copyCode \? codeBlocks\[copyCode\] : undefined/)
  assert.match(markdown, /<CopyButton text={text} label=\{t\('chat:copyCode'\)\}/)
  assert.match(activity, /activity\.name === 'Bash'.*input\.command/)
  assert.match(activity, /<CopyButton text={command} label=\{t\('chat:copyCode'\)\}/)
  assert.deepEqual([t('chat:copyMessage'), t('chat:copyReply'), t('chat:copyCode'), t('chat:copied')], ['메시지 복사', '답변 복사', '코드 복사', '복사됨'])
  assert.match(button, /await navigator\.clipboard\.writeText\(text\)/)
  assert.match(button, /feedbackMs = 2000[\s\S]*setTimeout\(\(\) => setCopied\(false\), feedbackMs\)/)
  assert.match(button, /catch \(error\) \{\s*console\.warn/)
  assert.match(css, /\.chat-message:hover > \.chat-copy-actions \.chat-message-copy,[\s\S]*?\.chat-copy-actions\.claude \.chat-message-copy:focus,/)
  assert.match(css, /\.chat-code-block\.claude:hover \.chat-code-copy,[\s\S]*?\.chat-bash-command:hover \.chat-code-copy \{ opacity: 1; \}/)
  assert.match(css, /\.chat-code-block\.codex \.chat-code-actions \{ display: flex/)
})
