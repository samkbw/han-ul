import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { claudeCommands, codexCommands, CommandCache } from '../src/main/commands'
import { Commands } from '../src/main/commands/service'
import { filterCommands, moveIndex, paletteQuery, pickCommand } from '../src/renderer/src/commandPalette'
import { fixture, waitFor } from './fakes'

const commands = [
  { name: 'config', description: 'Configure\nall settings', argumentHint: 'key=value' },
  { name: 'compact', description: 'Compact' }, { name: 'model', description: 'Model' },
  { name: 'clear', description: 'Clear' }, { name: 'custom:skill', description: 'Custom' }
]

test('Claude palette uses only initialize commands, exact fields and provider order without a cap', () => {
  const init = { commands, slash_commands: ['invented'], skills: ['extra'] }
  const list = claudeCommands(init)
  assert.deepEqual(list.map(({ name, description, argumentHint }) => ({ name, description, argumentHint })),
    commands.map(c => ({ ...c, argumentHint: 'argumentHint' in c ? c.argumentHint : undefined })))
  assert.deepEqual(filterCommands(list, ''), list)
  assert.deepEqual(filterCommands(list, 'co').map(c => c.name), ['config', 'compact'])
  assert.equal(filterCommands(claudeCommands({ commands: Array.from({ length: 113 }, (_, i) => ({ name: `cmd${i}` })) }), '').length, 113)
  assert.deepEqual(claudeCommands({}), [])
})

test('Codex uses enabled skills, full descriptions and the official dollar marker', () => {
  const list = codexCommands({ data: [{ skills: [
    { name: 'pdf', description: 'Full description', interface: { shortDescription: 'Short' }, enabled: true },
    { name: 'disabled', description: 'Off', enabled: false }, { name: 'other', description: 'Other', enabled: true }
  ] }] })
  assert.deepEqual(list.map(c => [c.name, c.description]), [['pdf', 'Full description'], ['other', 'Other']])
  assert.deepEqual(pickCommand(list[0]), { kind: 'insert', text: '$pdf ' })
  assert.deepEqual(codexCommands({}), [])
})

test('failure, unknown requests and missing methods return nothing without cross-project cache fallback', async () => {
  const f = fixture()
  try {
    let probes = 0
    Object.assign(f.adapters.codex, { listCommands: async () => { probes++; return codexCommands({ data: [{ skills: [{ name: 'pdf', description: 'PDF', enabled: true }] }] }) } })
    const service = new Commands(f.db, f.adapters)
    assert.deepEqual((await service.list('codex', f.cwd)).map(c => c.name), ['pdf'])
    await service.list('codex', f.cwd); assert.equal(probes, 1)
    Object.assign(f.adapters.codex, { listCommands: async () => { throw new Error('unknown variant') } })
    assert.deepEqual(await service.list('codex', path.join(f.cwd, 'other')), [])
    assert.deepEqual(await service.list('claude', f.cwd), [])
    Object.assign(f.adapters.claude, { listCommands: async () => [] })
    assert.deepEqual(await service.list('claude', f.cwd), [])
    const cache = new CommandCache()
    cache.put('a', f.cwd, claudeCommands({ commands })); cache.put('a', f.cwd, [])
    assert.deepEqual(cache.get('a', f.cwd), [])
    cache.forget('a'); assert.equal(cache.get('a', f.cwd), undefined)
  } finally { await f.cleanup() }
})

test('clear and model only insert text and renderer sends input without local command actions', () => {
  for (const name of ['clear', 'model']) assert.deepEqual(pickCommand(claudeCommands({ commands: [{ name }] })[0]), { kind: 'insert', text: `/${name} ` })
  const renderer = readFileSync(path.join(__dirname, '../src/renderer/src/components/ChatPanel.tsx'), 'utf8')
  assert.doesNotMatch(renderer, /appCommandFor|focusModel|onNew\?\.\(/)
  assert.match(renderer, /api\.invoke\('chat.send', id, composeAddon\(outgoing, making\), attachments, invertFollowup, choice, ideContext\)/)
  assert.equal(paletteQuery('/'), ''); assert.equal(paletteQuery('/model '), null)
  assert.equal(paletteQuery('hello /x'), null); assert.equal(paletteQuery('/a\nb'), null)
  assert.equal(moveIndex(0, -1, 3), 2); assert.equal(moveIndex(2, 1, 3), 0)
})

test('clear follows the new provider session and appends its history after the old session', async () => {
  const f = fixture()
  try {
    const service = f.createService(), c = service.create(f.project.id, 'slash', 'claude')
    service.send(c.id, 'tiny'); await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    const session = f.adapters.claude.sessions[0], original = session.sessionId
    session.emit({ t: 'done', text: 'before' }); await waitFor(() => !service.snapshot(c.id).active)
    service.send(c.id, '/clear'); await waitFor(() => session.sent.length === 2)
    assert.equal(session.sent[1], '/clear')
    session.sessionId = 'after-clear'
    session.emit({ t: 'done', text: '' }); await waitFor(() => !service.snapshot(c.id).active)
    service.send(c.id, '/model'); await waitFor(() => session.sent.length === 3)
    assert.equal(session.sent[2], '/model')
    session.emit({ t: 'done', text: "AI's own model answer" }); await waitFor(() => !service.snapshot(c.id).active)
    await service.refreshHistory(c.id)
    assert.equal(service.currentId(c.id), 'after-clear')
    assert.deepEqual(service.snapshot(c.id).messages.map(m => m.text), ['/model', "AI's own model answer"])
  } finally { await f.cleanup() }
})

test('/resume is a Han-ul action only when the official list has no resume command', async () => {
  const { withHanulActions, hanulAction } = await import('../src/renderer/src/commandPalette')
  const actions = withHanulActions([])
  assert.equal(actions[0].source, 'hanul')
  assert.deepEqual(pickCommand(actions[0]), { kind: 'action', name: 'resume' })
  assert.equal(hanulAction('/resume', actions), 'resume')
  const official = [{ name: 'resume', source: 'claude-command' as const }]
  assert.equal(withHanulActions(official), official)
  assert.equal(hanulAction('/resume', official), null)
  assert.equal(pickCommand(official[0]).kind, 'insert')
})
