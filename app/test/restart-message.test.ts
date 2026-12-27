import './helpers/i18n'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { takeRestartMessage } from '../src/main/restartMessage'

test('restart message is taken once, and old or broken ones are dropped', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hanul-restart-')), file = join(dir, 'restart-message.json')
  try {
    assert.equal(takeRestartMessage(dir), undefined)
    const message = { conversationId: 'c', text: '다시 켜짐' }
    writeFileSync(file, '\uFEFF' + JSON.stringify(message))
    assert.deepEqual(takeRestartMessage(dir), message)
    assert.equal(existsSync(file), false)
    writeFileSync(file, JSON.stringify(message))
    assert.equal(takeRestartMessage(dir, Date.now() + 11 * 60_000), undefined)
    assert.equal(existsSync(file), false)
    for (const bad of ['{', '{"conversationId":"c","text":" "}']) {
      writeFileSync(file, bad)
      assert.equal(takeRestartMessage(dir), undefined)
      assert.equal(existsSync(file), false)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
