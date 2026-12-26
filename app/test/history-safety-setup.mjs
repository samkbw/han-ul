import Database from 'better-sqlite3'
import { mkdirSync, readdirSync, copyFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
const root = resolve('test/logs/history-safety'), home = join(root, 'home'), data = join(root, 'user-data')
mkdirSync(data, { recursive: true }); mkdirSync(home, { recursive: true })
if (!existsSync(join(root, 'han-ul.db'))) {
  const original = new Database(join(process.env.APPDATA, 'han-ul/han-ul.db'), { readonly: true })
  await original.backup(join(root, 'han-ul.db')); original.close()
}
function copyTree(source, dest) {
  mkdirSync(dest, { recursive: true })
  for (const e of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, e.name), to = join(dest, e.name)
    if (e.isDirectory()) copyTree(from, to)
    else copyFileSync(from, to)
  }
}
for (const provider of ['codex', 'claude']) {
  const from = join(process.env.USERPROFILE, `.${provider}`), to = join(home, `.${provider}`)
  mkdirSync(to, { recursive: true })
  for (const name of provider === 'codex' ? ['auth.json', 'models_cache.json'] : ['.credentials.json', '.claude.json']) if (existsSync(join(from, name))) copyFileSync(join(from, name), join(to, name))
  copyTree(join(from, provider === 'codex' ? 'sessions' : 'projects'), join(to, provider === 'codex' ? 'sessions' : 'projects'))
  if (provider === 'codex') for (const name of ['state_5.sqlite', 'thread_history_1.sqlite']) {
    const source = new Database(join(from, name), { readonly: true }); await source.backup(join(to, name)); source.close()
  }
}
const db = new Database(join(root, 'han-ul.db'), { readonly: true }); await db.backup(join(data, 'han-ul.db')); db.close()
const target = new Database(join(data, 'han-ul.db'))
const existingProject = target.prepare('SELECT p.path FROM conversations c JOIN projects p ON p.id=c.project_id WHERE c.id=?').get('0767932f-63d8-48e9-af2e-04b51fb2c681')
if (existingProject) target.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('basic.workspace', existingProject.path)
for (const a of target.prepare('select id,provider,home from accounts').all()) if (a.home === join(process.env.USERPROFILE, `.${a.provider}`)) target.prepare('update accounts set home=? where id=?').run(join(home, `.${a.provider}`), a.id)
target.close()
const state = new Database(join(home, '.codex/state_5.sqlite'))
for (const row of state.prepare('select id,rollout_path from threads').all()) state.prepare('update threads set rollout_path=? where id=?').run(row.rollout_path.replace(join(process.env.USERPROFILE, '.codex'), join(home, '.codex')), row.id)
state.close()
console.log(JSON.stringify({ home, data }))
