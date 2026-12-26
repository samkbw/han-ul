import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

// Synthetic official-history fixture; production never writes or parses session files.
export function writeClaudeFixture(home, cwd, id, title, entrypoint = 'cli') {
  const dir = join(home, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${id}.jsonl`)
  const record = { type: 'user', sessionId: id, uuid: randomUUID(), parentUuid: null, isSidechain: false,
    cwd, entrypoint, version: '2.1.0', timestamp: new Date().toISOString(), message: { role: 'user', content: title } }
  writeFileSync(file, JSON.stringify(record) + '\n')
  return file
}
