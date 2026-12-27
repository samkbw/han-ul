import './helpers/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withCompactHistory } from '../src/main/transcript/compactHistory'

test('earlier messages before compaction are joined, kept ones not duplicated', () => {
  const records = [
    { type: 'user', uuid: 'a', parentUuid: null },
    { type: 'attachment', uuid: 'x', parentUuid: 'a' },
    { type: 'assistant', uuid: 'b', parentUuid: 'x' },
    { type: 'system', subtype: 'compact_boundary', uuid: 'c1', parentUuid: null, logicalParentUuid: 'b' },
    { type: 'user', uuid: 'd', parentUuid: 'c1' },
    { type: 'assistant', uuid: 'e', parentUuid: 'd' },
    { type: 'system', subtype: 'compact_boundary', uuid: 'c2', parentUuid: null, logicalParentUuid: 'e' },
    { type: 'user', uuid: 'f', parentUuid: 'c2' }
  ]
  const messages = [{ type: 'user', uuid: 'f' }]
  assert.deepEqual(withCompactHistory(messages, records).map(m => m.uuid), ['a', 'b', 'c1', 'd', 'e', 'c2', 'f'])
  assert.equal(withCompactHistory([{ type: 'user', uuid: 'a' }], records).length, 1)
})

test('the latest boundary gets its record back and sits where compaction happened', () => {
  const records = [
    { type: 'user', uuid: 'a', parentUuid: null },
    { type: 'assistant', uuid: 'b', parentUuid: 'a' },
    { type: 'system', subtype: 'compact_boundary', uuid: 'c', parentUuid: null, logicalParentUuid: 'b' },
    { type: 'user', uuid: 'd', parentUuid: 'c', isCompactSummary: true }
  ]
  // The message API drops the subtype and lists the preserved reply after the boundary.
  const messages = [{ type: 'system', uuid: 'c' }, { type: 'user', uuid: 'd', isCompactSummary: true }, { type: 'assistant', uuid: 'b' }]
  const full = withCompactHistory(messages, records)
  assert.deepEqual(full.map(m => m.uuid), ['a', 'd', 'b', 'c'])
  assert.equal(full.at(-1).subtype, 'compact_boundary')
})
