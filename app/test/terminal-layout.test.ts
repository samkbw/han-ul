import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clampTerminal, DEFAULT_TERMINAL, TERMINAL_SIZE } from '../src/shared/terminalLayout'

test('clampTerminal keeps valid values and falls back or clamps the rest', () => {
  assert.deepEqual(clampTerminal(null), DEFAULT_TERMINAL)
  assert.deepEqual(clampTerminal(undefined), DEFAULT_TERMINAL)
  assert.deepEqual(clampTerminal({ position: 'right', size: 300.4 }), { position: 'right', size: 300 })
  assert.deepEqual(clampTerminal({ position: 'tab' }), { position: 'tab', size: DEFAULT_TERMINAL.size })
  assert.deepEqual(clampTerminal({ position: 'left' as any, size: 1 }), { position: 'bottom', size: TERMINAL_SIZE.min })
  assert.equal(clampTerminal({ size: 99999 }).size, TERMINAL_SIZE.max)
  assert.equal(clampTerminal({ size: NaN }).size, DEFAULT_TERMINAL.size)
  assert.equal(clampTerminal({ size: Infinity }).size, DEFAULT_TERMINAL.size)
})
