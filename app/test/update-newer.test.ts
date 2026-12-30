import './helpers/i18n'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import Module, { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { UPDATE_CHECK_CHANNEL, UPDATE_RESTART_CHANNEL, UPDATE_STATE_CHANNEL, type UpdateState } from '../src/shared/update'
import { discardStage } from '../src/main/updateWindows/stagePreparation'

const require = createRequire(import.meta.url)
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

// 진짜 update.ts를 가짜 electron·electron-updater·미리 설치 위에서 돌린다.
async function fixture(options: { stage?: string; settings?: object } = {}) {
  const calls: string[] = []
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const server = { version: '2.0.0', fail: false, hang: false, download: true, answer: () => {} }
  const stage = { discard: true, launch: true as boolean | Error }
  let checking: Promise<unknown> | undefined
  const updater = Object.assign(new EventEmitter(), {
    autoDownload: true, autoInstallOnAppQuit: true, logger: null, allowPrerelease: false,
    // electron-updater처럼 진행 중인 확인은 함께 쓴다.
    checkForUpdates: () => checking ??= updater.doCheck().finally(() => { checking = undefined }),
    async doCheck() {
      calls.push('check')
      updater.emit('checking-for-update')
      if (server.hang) await new Promise<void>(resolve => { server.answer = resolve })
      await null
      if (server.fail) { const error = new Error('offline'); updater.emit('error', error); throw error }
      if (server.version === '1.0.0') { updater.emit('update-not-available'); return { isUpdateAvailable: false, updateInfo: { version: '1.0.0' } } }
      updater.emit('update-available', { version: server.version })
      if (updater.autoDownload) void updater.downloadUpdate().catch(() => {})
      return { isUpdateAvailable: true, updateInfo: { version: server.version } }
    },
    async downloadUpdate() {
      const { version } = server
      calls.push('download ' + version)
      await null
      if (!server.download) { const error = new Error('broken'); updater.emit('error', error); throw error }
      updater.emit('update-downloaded', { version, downloadedFile: version + '.exe', releaseNotes: '' })
    },
    quitAndInstall: () => calls.push('quitAndInstall')
  })
  const app = Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.0.0', quit: () => calls.push('quit') })
  const electron = { app, BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: (name: string, run: never) => handlers.set(name, run) }, shell: {} }
  const stubs: [RegExp, unknown][] = [
    [/^electron$/, electron], [/^electron-updater$/, { autoUpdater: updater }],
    [/updateWindows\/staged$/, {
      stageUpdate: async (_: string, version: string) => { calls.push('stage ' + version); return true },
      discardReadyStage: () => { calls.push('discard'); return stage.discard },
      keepComparisonInstaller: async (file: string) => { calls.push('keep ' + file) },
      launchReplacement: async (_: boolean, announced: boolean) => { calls.push(announced ? 'launch' : 'launch unannounced'); if (stage.launch instanceof Error) throw stage.launch; return stage.launch },
      markFailureNotified: () => {}
    }],
    [/updateWindows\/windows$/, { showUpdateProgress: async () => {}, closeUpdateProgress: () => {} }],
    [/notify\/popup$/, { showNotice: () => {}, isNoticeWindow: () => false }],
    [/^\.\/help$/, { githubReleaseNotes: async () => '' }]
  ]
  const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }
  const load = loader._load
  const files = ['../src/main/update.ts', '../src/main/updateCheck.ts'].map(file => require.resolve(file))
  for (const file of files) delete require.cache[file]
  loader._load = function (this: unknown, request, ...rest) {
    return stubs.find(([name]) => name.test(request))?.[1] ?? load.call(this, request, ...rest)
  }
  const db = new Database(':memory:')
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)')
  if (options.settings) db.prepare('INSERT INTO settings VALUES (?, ?)').run('update.settings', JSON.stringify(options.settings))
  try {
    const { startUpdates } = require('../src/main/update.ts')
    startUpdates('', () => true, db, options.stage && { phase: 'ready', version: options.stage }, async () => true, () => calls.push('resume'))
  } finally { loader._load = load }
  const { quitWithUpdate } = require('../src/main/update.ts')
  const event = { sender: { id: 1 } }
  return {
    calls, server, stage, db,
    take: () => calls.splice(0),
    state: () => handlers.get(UPDATE_STATE_CHANNEL)!(event) as UpdateState,
    check: async () => { handlers.get(UPDATE_CHECK_CHANNEL)!(event); await settle() },
    restart: () => handlers.get(UPDATE_RESTART_CHANNEL)!(event) as Promise<void>,
    quit: quitWithUpdate as () => void,
    end: () => { app.emit('before-quit'); db.close() }
  }
}

test('a newer version replaces the ready one, and the ready state stays while nothing newer is found', async t => {
  const update = await fixture()
  t.after(update.end)
  await update.check()
  assert.deepEqual(update.take(), ['check', 'download 2.0.0', 'keep 2.0.0.exe', 'stage 2.0.0'])
  assert.equal(update.state().status, 'ready')

  for (const change of [{ version: '2.0.0' }, { version: '1.0.0' }, { fail: true }]) {
    Object.assign(update.server, change)
    await update.check()
    assert.deepEqual(update.take(), ['check'])
    assert.equal(update.state().status, 'ready')
    assert.equal(update.state().version, '2.0.0')
  }
  Object.assign(update.server, { version: '2.1.0', fail: false })
  update.stage.discard = false
  await update.check()
  assert.deepEqual(update.take(), ['check', 'discard'])
  assert.equal(update.state().version, '2.0.0')

  update.stage.discard = true
  await update.check()
  assert.deepEqual(update.take(), ['check', 'discard', 'download 2.1.0', 'keep 2.1.0.exe', 'stage 2.1.0'])
  assert.equal(update.state().status, 'ready')
  assert.equal(update.state().version, '2.1.0')
})

test('restart checks once for a newer version first and otherwise installs the ready one', async t => {
  const update = await fixture({ stage: '2.0.0' })
  t.after(update.end)
  update.server.version = '2.1.0'
  await update.restart(); await settle()
  assert.deepEqual(update.take(), ['check', 'discard', 'download 2.1.0', 'keep 2.1.0.exe', 'stage 2.1.0'])
  assert.equal(update.state().preparing, false)
  await update.restart()
  assert.deepEqual(update.take(), ['launch', 'quit'])

  for (const change of [{ fail: true }, { hang: true }]) {
    const offline = await fixture({ stage: '2.0.0' })
    t.after(offline.end)
    Object.assign(offline.server, change)
    await offline.restart()
    assert.deepEqual(offline.take(), ['check', 'launch', 'quit'])
  }
})

test('a failed download after dropping the ready version is reported and the next check starts over', async t => {
  const update = await fixture({ stage: '2.0.0' })
  t.after(update.end)
  Object.assign(update.server, { version: '2.1.0', download: false })
  await update.check()
  assert.equal(update.state().status, 'error')
  update.server.download = true
  update.take()
  await update.check()
  assert.deepEqual(update.take(), ['check', 'download 2.1.0', 'keep 2.1.0.exe', 'stage 2.1.0'])
  assert.equal(update.state().status, 'ready')
})

test('a restored update that cannot start downloads again instead of offering a missing installer', async t => {
  const update = await fixture({ stage: '2.0.0' })
  t.after(update.end)
  update.stage.launch = new Error('missing')
  await assert.rejects(update.restart(), /missing/); await settle()
  assert.deepEqual(update.take(), ['check', 'launch', 'resume', 'check', 'download 2.0.0', 'keep 2.0.0.exe', 'stage 2.0.0'])
  assert.equal(update.state().status, 'ready')
  assert.equal(update.state().installerFallback, false)
})

test('a slow check shared with the restart still downloads after the replacement fails', async t => {
  const update = await fixture({ stage: '2.0.0' })
  t.after(update.end)
  update.server.hang = true
  update.stage.launch = new Error('missing')
  const restarted = assert.rejects(update.restart(), /missing/)
  await new Promise(resolve => setTimeout(resolve, 2100))
  update.server.answer()
  await restarted; await settle()
  assert.deepEqual(update.take(), ['check', 'launch', 'resume', 'download 2.0.0', 'keep 2.0.0.exe', 'stage 2.0.0'])
  assert.equal(update.state().status, 'ready')
})

test('a restored update that cannot start while quitting quits and leaves the notice for the next start', async t => {
  const update = await fixture({ stage: '2.0.0' })
  t.after(update.end)
  update.stage.launch = new Error('missing')
  update.quit(); await settle()
  assert.deepEqual(update.take(), ['launch unannounced', 'quit'])
})

test('discarding a ready stage removes its record and files but never an interrupted replacement', () => {
  const folder = mkdtempSync(join(tmpdir(), 'hanul-discard-'))
  const live = join(folder, 'Han-ul'), file = join(folder, 'staged.json')
  const write = (phase: string) => writeFileSync(file, JSON.stringify({ installDir: live, version: '2', phase }))
  try {
    mkdirSync(live + '.new'); writeFileSync(join(live + '.new', 'a'), '')
    write('replacing')
    assert.throws(() => discardStage(file, live))
    write('ready'); mkdirSync(live + '.old')
    assert.throws(() => discardStage(file, live))
    assert.equal(existsSync(join(live + '.new', 'a')), true)
    rmSync(live + '.old', { recursive: true })
    discardStage(file, live)
    assert.equal(existsSync(file), false)
    assert.equal(existsSync(live + '.new'), false)
  } finally { rmSync(folder, { recursive: true, force: true }) }
})

test('the downloaded installer becomes the base for the next differential download', async () => {
  const { keepComparisonInstaller } = require('../src/main/updateWindows/staged.ts')
  const folder = mkdtempSync(join(tmpdir(), 'hanul-base-'))
  try {
    writeFileSync(join(folder, 'installer.exe'), 'old')
    writeFileSync(join(folder, 'setup.exe'), 'new')
    await keepComparisonInstaller(join(folder, 'setup.exe'), folder)
    assert.equal(readFileSync(join(folder, 'installer.exe'), 'utf8'), 'new')
    await keepComparisonInstaller(join(folder, 'missing.exe'), folder)
    assert.equal(readFileSync(join(folder, 'installer.exe'), 'utf8'), 'new')
  } finally { rmSync(folder, { recursive: true, force: true }) }
})
