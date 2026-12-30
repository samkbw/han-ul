import { describe, test } from 'node:test'
import './helpers/i18n'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, readdirSync, rmdirSync, unlinkSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { resolve, join, dirname } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os' // 실제 상태 파일과 같은 AppData\Local 아래
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { log } from '../src/main/log'
import { prepareStage } from '../src/main/updateWindows/stagePreparation'
import { reconcileStage, type StageState } from '../src/main/updateWindows/stageState'
import { createRequire } from 'node:module'
import koffi from 'koffi'

const require = createRequire(import.meta.url)

test('a committed update with cleanup interrupted is complete when the new app starts', () => {
  const folder = mkdtempSync(join(tmpdir(), 'hanul-committed-'))
  const state = join(folder, 'staged.json')
  try {
    writeFileSync(state, JSON.stringify({ installDir: folder, phase: 'committed', version: '2' }))
    assert.equal(reconcileStage(state, folder, '1')?.phase, 'committed')
    assert.equal(reconcileStage(state, folder, '2')?.phase, 'complete')
    assert.equal(readState(state).phase, 'complete')
  } finally {
    clean(folder)
  }
})

test('only pending versions newer than the running app remain eligible', () => {
  const folder = mkdtempSync(join(tmpdir(), 'hanul-version-'))
  const file = join(folder, 'staged.json')
  try {
    for (const phase of ['ready', 'staging', 'failed']) {
      for (const [version, running, expected] of [
        ['0.1.22', '0.1.23', 'complete'], ['0.1.22', '0.1.22', 'complete'], ['0.1.22', '0.1.21', phase],
        ['0.1.22-beta.2', '0.1.22-beta.10', 'complete'], ['0.1.22-rc.1', '0.1.22', 'complete'],
        ['0.1.22', '0.1.22-rc.1', phase], ['0.1.22+build.1', '0.1.22+build.2', 'complete']
      ]) {
        writeFileSync(file, JSON.stringify({ installDir: folder, version, phase, reason: 'previous' }))
        assert.equal(reconcileStage(file, folder, running)?.phase, expected)
        assert.equal(readState(file).phase, expected)
      }
    }
    for (const phase of ['replacing', 'registering', 'committed', 'recovery']) {
      writeFileSync(file, JSON.stringify({ installDir: folder, version: '0.1.22', phase }))
      assert.equal(reconcileStage(file, folder, '0.1.23')?.phase, phase)
    }
  } finally {
    clean(folder)
  }
})

describe('interrupted preparation', { skip: process.platform !== 'win32', concurrency: true }, () => {
  const scenario = async (run: (file: string, pending: StageState, next: string, start: () => Promise<void>) => Promise<void>) => {
    const folder = mkdtempSync(resolve('../probe/미리 설치-'))
    const file = join(folder, 'staged.json')
    const installDir = join(folder, 'Han-ul')
    const next = installDir + '.new'
    const pending: StageState = { installDir, version: '0.1.23', phase: 'staging', reason: '',
      registryKey: 'Software\\HanulProbe-test', installerPath: process.execPath }
    mkdirSync(next)
    writeFileSync(join(next, 'partial'), 'partial')
    const start = async () => {
      assert.equal(existsSync(next), false)
      assert.equal(existsSync(file), false)
      writeFileSync(file, JSON.stringify(pending))
    }
    try { await run(file, pending, next, start) } finally { clean(folder) }
  }

  for (const kind of ['dead PID', 'reused PID', 'missing PID', 'broken JSON', 'missing journal', 'newer installed app']) {
    test('restarts from scratch with ' + kind, () => scenario(async (file, pending, next, start) => {
      const previous: StageState = { ...pending, version: '0.1.22', installerPid: 999999999 }
      if (kind === 'reused PID') {
        previous.installerPid = process.pid
        previous.installerPath = join(dirname(file), 'other.exe')
      }
      if (kind === 'missing PID') delete previous.installerPid
      if (kind === 'broken JSON') writeFileSync(file, '{')
      else if (kind !== 'missing journal') writeFileSync(file, JSON.stringify(previous))
      const running = kind === 'newer installed app' ? '0.1.22' : '0.1.21'
      await prepareStage(file, pending, running, start, dirname(file))
      assert.equal(readState(file).phase, 'staging')
      assert.equal(existsSync(next), false)
    }))
  }

  for (const record of ['{', '', 'staging', 'replacing']) {
    test('preserves .old and .new with ' + (record || 'no record'), () => scenario(async (file, pending, next, start) => {
      const old = pending.installDir + '.old'
      mkdirSync(old)
      writeFileSync(join(old, 'hanul-replacing'), 'backup')
      const content = record === '{' ? record : JSON.stringify({ ...pending, phase: record, installerPid: 999999999 })
      if (record) writeFileSync(file, content)
      await assert.rejects(prepareStage(file, pending, '0.1.21', start, dirname(file)), /requires recovery/)
      assert.equal(readFileSync(join(old, 'hanul-replacing'), 'utf8'), 'backup')
      assert.equal(readFileSync(join(next, 'partial'), 'utf8'), 'partial')
      assert.equal(record ? readFileSync(file, 'utf8') : '', record ? content : '')
    }))
  }

  test('waits for the active installer with and without a recorded PID', async () => {
    for (const withPid of [true, false]) {
      await scenario(async (file, pending, next) => {
        const script = [
          "const fs = require('node:fs')",
          "const path = require('node:path')",
          "const next = process.argv[1].slice(8)",
          "process.stdin.on('end', () => {",
          "  fs.mkdirSync(path.join(next, 'resources'))",
          "  for (const name of ['Han-ul.exe', 'Uninstall Han-ul.exe', 'resources/app.asar']) fs.writeFileSync(path.join(next, name), '')",
          "  fs.writeFileSync(path.join(next, 'hanul-stage-version'), '0.1.23')",
          "})",
          "process.stdin.resume()"
        ].join('\n')
        const child = spawn(process.execPath, ['-e', script, '--', '--stage=' + next], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
        const exited = once(child, 'exit')
        const info = log.info
        let waiting = false
        log.info = (module, message) => {
          info(module, message)
          if (message === '미리 설치 종료 대기 pid=' + child.pid) {
            waiting = true
            child.stdin.end()
          }
        }
        try {
          writeFileSync(file, JSON.stringify({ ...pending, installerPid: withPid ? child.pid : undefined }))
          assert.equal(await prepareStage(file, pending, '0.1.22', async () => assert.fail('started a second installer'), dirname(file)), true)
          assert.equal(waiting, true)
          assert.equal(readState(file).phase, 'ready')
        } finally {
          log.info = info
          child.stdin.end()
          await exited
        }
      })
    }
  })
})

test('a Windows journal reader holds the mutex until its file handle is closed', { skip: process.platform !== 'win32' }, () => {
  const folder = mkdtempSync(resolve('../probe/journal-lock-'))
  const state = join(folder, 'staged.json')
  const child = `
    const assert = require('node:assert/strict')
    const fs = require('node:fs')
    const path = require('node:path')
    const { replaceJournal, withJournalLock } = require(process.env.HANUL_JOURNAL_MODULE)
    const state = process.env.HANUL_JOURNAL_STATE
    const written = withJournalLock(() => { replaceJournal(state, 'new'); return true }, path.dirname(state))
    if (process.argv.includes('locked')) assert.equal(written, undefined)
    else {
      assert.equal(written, true)
      assert.equal(withJournalLock(() => fs.readFileSync(state, 'utf8'), path.dirname(state)), 'new')
    }
  `
  try {
    writeFileSync(state, 'old')
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
      $ErrorActionPreference = 'Stop'
      $state = $env:HANUL_JOURNAL_STATE
      $mutex = [Threading.Mutex]::new($false, ('Local\\HanulStagedUpdate-' + (Split-Path -Leaf (Split-Path -Parent $state))))
      try {
        if (!$mutex.WaitOne(0)) { throw 'Probe mutex is occupied' }
        try {
          $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
          $reader = [IO.File]::Open($state, 'Open', 'Read', $share)
          try {
            & $env:HANUL_PROBE_NODE --require $env:HANUL_PROBE_TSX -e $env:HANUL_JOURNAL_CHILD locked
            if ($LASTEXITCODE) { exit $LASTEXITCODE }
            if ($reader.ReadByte() -ne 111) { throw 'Journal changed during read' }
          } finally { $reader.Dispose() }
        } finally { $mutex.ReleaseMutex() }
      } finally { $mutex.Dispose() }
      & $env:HANUL_PROBE_NODE --require $env:HANUL_PROBE_TSX -e $env:HANUL_JOURNAL_CHILD
      exit $LASTEXITCODE
    `], { windowsHide: true, encoding: 'utf8', env: {
      ...process.env, HANUL_PROBE_NODE: process.execPath, HANUL_PROBE_TSX: require.resolve('tsx/cjs'),
      HANUL_JOURNAL_MODULE: resolve('src/main/updateWindows/journal.ts'),
      HANUL_JOURNAL_STATE: state, HANUL_JOURNAL_CHILD: child
    } })
    assert.equal(result.status, 0, result.error?.message + '\n' + result.stderr + result.stdout)
  } finally {
    for (const file of readdirSync(folder)) unlinkSync(join(folder, file))
    rmdirSync(folder)
  }
})

test('an installer without replacement protocol 2 is discarded before launch', { skip: process.platform !== 'win32' }, () => {
  const folder = mkdtempSync(resolve('../probe/legacy-stage-'))
  const live = join(folder, 'Han-ul')
  const journal = join(folder, 'staged.json')
  try {
    mkdirSync(live + '.new')
    // node.exe has no Han-ul protocol marker and makes no installation changes.
    writeFileSync(journal, JSON.stringify({
      installerPath: process.execPath, installDir: live, phase: 'ready', version: '0.1.17'
    }))
    const child = spawnSync(require('electron') as string, ['--require', require.resolve('tsx/cjs'), '-e', `
      const { launchReplacement } = require('./src/main/updateWindows/staged.ts')
      launchReplacement(true, true, process.env.HANUL_PROBE_FOLDER, true).then(
        launched => require('node:assert/strict').equal(launched, false)
      ).catch(error => { console.error(error); process.exitCode = 1 })
    `], { windowsHide: true, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', HANUL_PROBE_FOLDER: folder } })
    assert.equal(child.status, 0, child.stderr)
    assert.match(child.stderr, /교체 프로토콜 2 미지원/)
    assert.equal(existsSync(journal), false)
    assert.equal(existsSync(live + '.new'), false)
  } finally {
    if (existsSync(journal)) unlinkSync(journal)
    if (existsSync(live + '.new')) rmdirSync(live + '.new')
    rmdirSync(folder)
  }
})

const version = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version
const installer = resolve(process.env.HANUL_PROBE_DIST ?? 'dist', `han-ul-setup-${version}.exe`)
const probeAsar = process.env.HANUL_PROBE_DIST
  ? resolve(process.env.HANUL_PROBE_DIST, 'win-unpacked/resources/app.asar') : undefined
const noInstaller = existsSync(installer) ? false : '빌드한 설치 파일(dist)이 없어 교체 모드 시험을 건너뜀'
const readUtf16 = (file: string) => {
  const data = readFileSync(file)
  return data[0] === 0xff && data[1] === 0xfe ? data.subarray(2).toString('utf16le') : data.toString('utf8')
}
const readState = (file: string) => JSON.parse(readUtf16(file)) as { phase: string, reason: string, installerPath: string, holders: string }
const reg = (...args: string[]) => {
  const result = spawnSync('reg.exe', args, { windowsHide: true, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout
}
const regValue = (key: string, name: string) => /REG_\w+\s+(.*)/.exec(reg('query', 'HKCU\\' + key, '/v', name))![1].trim()
// 실제 키가 아닌 시험용 HKCU\Software\HanulProbe-* 키에 제거 등록을 만든다.
const probeRegistration = (live: string) => {
  const key = 'Software\\HanulProbe-' + randomUUID()
  for (const [name, type, value] of [['UninstallString', 'REG_SZ', `"${join(live, 'Uninstall Han-ul.exe')}" /currentuser`],
    ['DisplayName', 'REG_SZ', 'Han-ul 1'], ['DisplayVersion', 'REG_SZ', '1'], ['EstimatedSize', 'REG_DWORD', '1']]) {
    reg('add', 'HKCU\\' + key, '/v', name, '/t', type, '/d', value, '/f')
  }
  return key
}
// Node 24 rmSync(recursive)는 한글 경로에서 프로세스가 비정상 종료되어 직접 지운다.
const clean = (folder: string): void => {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) clean(path)
    else unlinkSync(path)
  }
  rmdirSync(folder)
}
const replaceArgs = (state: string, live: string, key: string, ...extra: string[]) => ['/S', `--replace-staged="${state}"`,
  `--install-dir="${live}"`, '--version="2"', `--uninstall-key="${key}"`, '--probe', ...extra]

const runInstaller = (args: string[]) => new Promise<number | null>((done, reject) => {
  const child = spawn(installer, args, { windowsHide: true, windowsVerbatimArguments: true, argv0: `"${installer}"`, stdio: 'ignore' })
  child.once('error', reject)
  child.once('exit', done)
})
const noProbe = process.platform !== 'win32' ? true : noInstaller
const changesFile = 'hanul-stage-changes'
const utf16 = (text: string) => Buffer.from(text, 'utf16le')

type Release = (() => void | Promise<void>) | void
// 현재 설치본과 새 버전: 바뀐 파일(실행 파일·version.txt), 그대로인 파일(held.txt), 새로 생긴 파일(added), 없어진 파일(removed).
async function replaceScenario(name: string, prepare: (paths: { live: string, next: string, old: string, key: string, logFile: string, state: string, extra: string[] }) => Release | Promise<Release>, ...extra: string[]) {
  mkdirSync(resolve('../probe'), { recursive: true })
  const base = mkdtempSync(resolve('../probe/한글 공백 교체 모드-'))
  // 상태 잠금 이름이 상태 폴더 이름으로 정해지므로 시험마다 다르게 둔다.
  const folder = join(base, name + '-' + randomUUID().slice(0, 8))
  const live = join(folder, 'Han-ul')
  const next = live + '.new'
  const old = live + '.old'
  const exe = readFileSync(join(process.env.SystemRoot!, 'System32', 'where.exe'))
  for (const [dir, tag] of [[live, 'old'], [next, 'new']]) {
    mkdirSync(join(dir, 'resources'), { recursive: true })
    writeFileSync(join(dir, 'Han-ul.exe'), Buffer.concat([exe, Buffer.from(tag)]))
    writeFileSync(join(dir, 'Uninstall Han-ul.exe'), exe)
    writeFileSync(join(dir, 'version.txt'), tag)
    writeFileSync(join(dir, 'resources', 'held.txt'), 'held')
  }
  mkdirSync(join(next, '새 폴더'))
  writeFileSync(join(next, '새 폴더', 'added 파일.txt'), 'added')
  writeFileSync(join(live, 'resources', 'removed.txt'), 'removed')
  const key = probeRegistration(live)
  try {
    const state = join(folder, 'staged.json')
    const release = await prepare({ live, next, old, key, state, extra, logFile: join(folder, 'replace-install.log') })
    writeFileSync(state, JSON.stringify({ installDir: live, registryKey: key, version: '2', phase: 'ready', reason: '', installerPath: installer }))
    const started = performance.now()
    const args = extra.includes('--recover=1')
      ? ['/S', '--probe', '--replace-staged="' + state + '"', ...extra]
      : replaceArgs(state, live, key, ...extra)
    const code = await runInstaller(args).finally(() => release?.())
    const elapsed = Math.round(performance.now() - started)
    const log = readUtf16(join(folder, 'replace-install.log'))
    const status = readState(state)
    assert.equal(status.installerPath, installer)
    assert.doesNotMatch(log, /state save failed/)
    assert.match(log, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \| \d+ ms \| replacement started/)
    const exists = (...parts: string[]) => existsSync(join(live, ...parts))
    // 시험 폴더를 지우기 전에 결과를 모은다.
    const files = {
      version: readFileSync(join(live, 'version.txt'), 'utf8'), exe: readFileSync(join(live, 'Han-ul.exe')).subarray(-3).toString(),
      held: readFileSync(join(live, 'resources', 'held.txt'), 'utf8'), added: exists('새 폴더', 'added 파일.txt'),
      removed: exists('resources', 'removed.txt'), list: exists(changesFile) || exists('hanul-replacing'), old: existsSync(old), next: existsSync(next),
      displayVersion: regValue(key, 'DisplayVersion'), displayName: regValue(key, 'DisplayName')
    }
    const expectVersion = (version: 'old' | 'new') => {
      const updated = version === 'new'
      assert.equal(code, updated ? 0 : 1, log)
      assert.equal(status.phase, updated ? 'complete' : 'failed', log)
      assert.deepEqual(files, { version, exe: version, held: 'held', added: updated, removed: !updated, list: false, old: false, next: !updated,
        displayVersion: updated ? '2' : '1', displayName: updated ? 'Han-ul 2' : 'Han-ul 1' }, log)
    }
    console.log(`${name}: ${elapsed}ms`)
    return { log, status, elapsed, expectVersion, code, files }
  } finally {
    reg('delete', 'HKCU\\' + key, '/f')
    clean(base)
  }
}
// 이름 바꾸기도 막도록 파일을 연다(Node의 openSync는 이름 바꾸기를 허용한다).
const holdFile = (file: string, share = 1) => {
  const kernel = koffi.load('kernel32.dll')
  const handle = kernel.func('void * __stdcall CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)')(file, 0x80000000, share, null, 3, 0x80, null)
  return () => { kernel.func('int __stdcall CloseHandle(void *)')(handle) }
}
const holder = new RegExp(String.raw`(Node\.js JavaScript Runtime|node\.exe) \(pid ${process.pid}, \w+\)`)
const move = (from: string, to: string) => { mkdirSync(dirname(to), { recursive: true }); renameSync(from, to) }
const changeList = 'R|Han-ul.exe\r\nR|version.txt\r\nR|새 폴더\\added 파일.txt\r\nD|resources\\removed.txt\r\nE\r\n'
const beginSwap = (old: string, version = '2') => {
  mkdirSync(old)
  writeFileSync(join(old, 'hanul-old-version'), utf16('1'))
  writeFileSync(join(old, 'hanul-replacing'), utf16(version + '\r\n:::\r\n' + changeList))
}

// 이 시험이 만든 키에만 값 쓰기 거부를 걸고, 결과를 읽기 전에 해제한다.
const denyProbeWrites = (key: string) => {
  assert.match(key, /^Software\\HanulProbe-[\da-f-]+$/)
  const change = (operation: 'AddAccessRule' | 'RemoveAccessRuleSpecific') => {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference = 'Stop'\n" +
      "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('" + key + "', [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree, [Security.AccessControl.RegistryRights]'ReadPermissions,ChangePermissions')\n" +
      "$acl = $key.GetAccessControl()\n" +
      "$rule = [Security.AccessControl.RegistryAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User, 'SetValue', 'Deny')\n" +
      "$acl." + operation + "($rule)\n$key.SetAccessControl($acl)\n$key.Close()"
    ], { windowsHide: true, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
  }
  change('AddAccessRule')
  return () => change('RemoveAccessRuleSpecific')
}

const committed = ({ live, next, old, key }: { live: string, next: string, old: string, key: string }) => {
  beginSwap(old)
  for (const file of ['Han-ul.exe', 'version.txt']) {
    move(join(live, file), join(old, file))
    move(join(next, file), join(live, file))
  }
  move(join(next, '새 폴더', 'added 파일.txt'), join(live, '새 폴더', 'added 파일.txt'))
  move(join(live, 'resources', 'removed.txt'), join(old, 'resources', 'removed.txt'))
  reg('add', 'HKCU\\' + key, '/v', 'DisplayName', '/t', 'REG_SZ', '/d', 'Han-ul 2', '/f')
  reg('add', 'HKCU\\' + key, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', '2', '/f')
}

// 설치 폴더의 Han-ul.exe(cmd.exe 복사본)를 본체로 띄우고, 그 본체를 부모로 하는 Han-ul.exe를 자식으로 띄운다.
// 둘 다 시험이 연 파이프를 읽으며 멈춰 있어, 본체를 끝낸 뒤에도 자식은 release()를 부를 때까지 확실히 살아 있다.
async function processTree(live: string, childArgs: string) {
  const file = join(live, 'Han-ul.exe')
  writeFileSync(file, Buffer.concat([readFileSync(join(process.env.SystemRoot!, 'System32', 'cmd.exe')), Buffer.from('old')]))
  const pipe = String.raw`\\.\pipe\hanul-probe-` + randomUUID()
  const sockets: Socket[] = []
  const server = createServer()
  const connected = new Promise<void>(done => server.on('connection', socket => {
    socket.on('error', () => {}) // 읽던 프로세스가 끝나며 파이프를 닫는다.
    if (sockets.push(socket) === 2) done()
  }))
  server.listen(pipe)
  const parent = spawn(file, [`/d /c set /p x=<${pipe}`],
    { windowsHide: true, windowsVerbatimArguments: true, argv0: `"${file}"`, stdio: 'ignore' })
  const parentExited = once(parent, 'exit')
  // Electron과 같은 명령줄(<실행 파일> 뒤 공백 하나)이 되도록 부모만 지정해 직접 띄운다.
  const kernel = koffi.load('kernel32.dll')
  const close = kernel.func('int __stdcall CloseHandle(intptr_t)')
  const size = Buffer.alloc(8)
  const initialize = kernel.func('int __stdcall InitializeProcThreadAttributeList(void *, uint32_t, uint32_t, void *)')
  initialize(null, 1, 0, size)
  const attributes = Buffer.alloc(Number(size.readBigUInt64LE()))
  assert.ok(initialize(attributes, 1, 0, size))
  const parentHandle = kernel.func('intptr_t __stdcall OpenProcess(uint32_t, int, uint32_t)')(0x80, 0, parent.pid) // PROCESS_CREATE_PROCESS
  assert.ok(parentHandle)
  const parentValue = Buffer.alloc(8)
  parentValue.writeBigInt64LE(BigInt(parentHandle))
  // PROC_THREAD_ATTRIBUTE_PARENT_PROCESS
  assert.ok(kernel.func('int __stdcall UpdateProcThreadAttribute(void *, uint32_t, uintptr_t, void *, uintptr_t, void *, void *)')(attributes, 0, 0x20000, parentValue, 8, null, null))
  const startup = Buffer.alloc(112) // STARTUPINFOEXW: 크기, 끝의 속성 목록 주소
  startup.writeUInt32LE(startup.length)
  startup.writeBigUInt64LE(BigInt(koffi.address(attributes)), 104)
  const created = Buffer.alloc(24) // PROCESS_INFORMATION: 프로세스·스레드 핸들, PID
  // EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW
  assert.ok(kernel.func('int __stdcall CreateProcessW(str16, void *, void *, void *, int, uint32_t, void *, void *, void *, void *)')(
    file, utf16(`"${file}" ${childArgs}/d /c set /p x=<${pipe}\0`), null, null, 0, 0x08080000, null, null, startup, created))
  close(parentHandle)
  close(created.readBigInt64LE(8))
  // 자식이 끝난 뒤에도 이 핸들이 남아 다른 프로세스의 OpenProcess가 성공한다.
  const handle = created.readBigInt64LE(0)
  const child = created.readUInt32LE(16)
  await connected
  const wait = (ms: number) => kernel.func('uint32_t __stdcall WaitForSingleObject(intptr_t, uint32_t)')(handle, ms) as number
  const release = () => { for (const socket of sockets) socket.destroy(); assert.equal(wait(10_000), 0) }
  return {
    parent: parent.pid!, child, release, childAlive: () => wait(0) === 258,
    endParent: async () => { parent.kill(); await parentExited },
    close: async () => {
      release()
      parent.kill()
      await parentExited
      close(handle)
      server.close()
    }
  }
}
// 교체 로그에 문구가 나오면 한 번 실행한다.
const onLog = (logFile: string, text: string, run: () => void) => {
  const timer = setInterval(() => {
    if (existsSync(logFile) && readUtf16(logFile).includes(text)) { clearInterval(timer); run() }
  }, 5)
  return () => clearInterval(timer)
}

describe('processes left by Han-ul', { concurrency: true, skip: noProbe, timeout: 120_000 }, () => {
  for (const early of [false, true]) {
    test('waits for an Electron child that outlives Han-ul' + (early ? ' when Han-ul exited before the installer looked' : ''), async () => {
      let parent = 0, child = 0, alive = false
      const { log, expectVersion } = await replaceScenario(early ? 'child-early' : 'child', async ({ live, logFile, extra }) => {
        const tree = await processTree(live, '--type=utility ')
        ;({ parent, child } = tree)
        extra.push('--initiator=' + parent)
        if (early) await tree.endParent()
        const stops = [
          onLog(logFile, `process ${parent} wait start`, () => { void tree.endParent() }),
          onLog(logFile, `child process ${child} wait start`, () => { alive = tree.childAlive(); tree.release() })
        ]
        return async () => { for (const stop of stops) stop(); await tree.close() }
      })
      assert.match(log, new RegExp(early ? `process ${parent} (already exited|not open: win32=87)` : `process ${parent} wait complete: result=0`))
      assert.equal(alive, true, log)
      assert.match(log, new RegExp(`child process ${child} wait complete: result=0[\\s\\S]*initiator exited[\\s\\S]*found=0`))
      expectVersion('new')
    })
  }

  for (const [name, childArgs, initiator] of [
    ['a Node-mode child of Han-ul', '', true], ['a tool connector started by another program', '', false],
    ['an Electron child of another Han-ul', '--type=utility ', false]
  ] as const) {
    test('stops without waiting for ' + name, async () => {
      let child = 0, alive = false
      const { log, status, expectVersion } = await replaceScenario('connector', async ({ live, logFile, extra }) => {
        const tree = await processTree(live, childArgs)
        child = tree.child
        if (initiator) extra.push('--initiator=' + tree.parent)
        else await tree.endParent()
        const stop = onLog(logFile, `process ${tree.parent} wait start`, () => { void tree.endParent() })
        return async () => { stop(); alive = tree.childAlive(); await tree.close() }
      })
      assert.equal(alive, true, log)
      assert.doesNotMatch(log, /child process \d+ wait start/)
      assert.equal(status.reason, `Han-ul or the Han-ul tool connector is still running (pid ${child})`, log)
      expectVersion('old')
    })
  }
})

describe('NSIS replacement mode', { concurrency: true, skip: noProbe, timeout: 120_000 }, () => {
  test('replaces only the changed files', async () => {
    const { log, status, expectVersion } = await replaceScenario('success', () => {})
    assert.match(log, /process scan complete[\s\S]*change list missing or outdated[\s\S]*changes: replace=3 delete=1[\s\S]*replacing[\s\S]*files replaced[\s\S]*registering[\s\S]*committed[\s\S]*backup cleanup complete[\s\S]*exit=0/)
    const command = /recovery registered: (.*)/.exec(log)![1]
    assert.ok(command.length <= 260, command)
    assert.match(command, /^".*" \/S --replace-staged=".*" --recover=1 --probe$/)
    assert.equal(status.holders, '')
    expectVersion('new')
  })
  test('an unchanged file in use does not stop the update', async () => {
    const { log, expectVersion } = await replaceScenario('unchanged-busy', ({ live }) => {
      return holdFile(join(live, 'resources', 'held.txt'))
    })
    assert.doesNotMatch(log, /file in use/)
    expectVersion('new')
  })
  test('a changed file held to the end restores every file and names the holder', async () => {
    const { log, status, elapsed, expectVersion } = await replaceScenario('locked', ({ live }) => {
      return holdFile(join(live, 'version.txt'))
    })
    assert.match(log, /retrying in 5 seconds: win32=32 .*version\.txt[\s\S]*move failed: win32=32 .*version\.txt[\s\S]*previous installation restored/)
    assert.equal(log.match(/retrying/g)?.length, 1)
    assert.ok(elapsed >= 5000, String(elapsed))
    assert.match(status.holders, holder, log)
    assert.match(status.reason, /^Moving .*version\.txt failed \(win32=32\); file in use by/)
    expectVersion('old')
  })
  test('a swap interrupted between files is rolled back', async () => {
    const { log, expectVersion } = await replaceScenario('interrupted', ({ live, next, old }) => {
      beginSwap(old)
      move(join(live, 'Han-ul.exe'), join(old, 'Han-ul.exe'))
      move(join(next, 'Han-ul.exe'), join(live, 'Han-ul.exe'))
      move(join(next, '새 폴더', 'added 파일.txt'), join(live, '새 폴더', 'added 파일.txt'))
      move(join(live, 'version.txt'), join(old, 'version.txt'))
    })
    assert.match(log, /Interrupted replacement[\s\S]*previous installation restored/)
    assert.match(log, /previous version launch skipped/)
    assert.doesNotMatch(log, /previous version launch requested/)
    expectVersion('old')
  })
  test('a committed swap is completed', async () => {
    const { log, expectVersion } = await replaceScenario('committed', committed)
    assert.match(log, /interrupted replacement was committed[\s\S]*backup cleanup complete/)
    expectVersion('new')
  })
  test('cleanup that cannot remove the start marker keeps the whole backup for the next run', async () => {
    let kept: string[] = []
    const { log, code, status, files } = await replaceScenario('locked-cleanup', paths => {
      committed(paths)
      const release = holdFile(join(paths.old, 'hanul-replacing'))
      return () => { kept = readdirSync(paths.old).sort(); release() }
    })
    assert.equal(code, 0, log)
    assert.equal(status.phase, 'complete')
    assert.equal(files.version, 'new')
    assert.match(log, /backup cleanup incomplete/)
    assert.deepEqual(kept, ['Han-ul.exe', 'hanul-old-version', 'hanul-replacing', 'resources', 'version.txt'].sort())
  })
  test('a locked replacement list keeps the backup and schedules recovery', async () => {
    const { status, files } = await replaceScenario('locked-list', ({ old }) => {
      beginSwap(old)
      return holdFile(join(old, 'hanul-replacing'), 0)
    })
    assert.equal(status.phase, 'recovery')
    assert.match(status.reason, /Reading the replacement list failed/)
    assert.equal(files.old, true)
  })

  test('a failed restart after commit restores the saved previous registration', async () => {
    const { log, expectVersion } = await replaceScenario('restart-failed', paths => {
      committed(paths)
      writeFileSync(join(paths.live, 'Han-ul.exe'), 'invalid executable')
    }, '--restart')
    assert.match(log, /Starting the new version failed/)
    assert.match(log, /previous version launch requested/)
    expectVersion('old')
  })

  test('a second interruption during rollback resumes from the remaining backup', async () => {
    const { expectVersion } = await replaceScenario('rollback', paths => {
      committed(paths)
      const { live, next, old, key } = paths
      reg('add', 'HKCU\\' + key, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', '1', '/f')
      move(join(live, 'Han-ul.exe'), join(next, 'Han-ul.exe'))
      move(join(old, 'Han-ul.exe'), join(live, 'Han-ul.exe'))
      move(join(live, 'version.txt'), join(next, 'version.txt'))
      move(join(old, 'version.txt'), join(live, 'version.txt'))
    })
    expectVersion('old')
  })

  test('an old whole-folder backup without a list is removed', async () => {
    const { expectVersion } = await replaceScenario('legacy-old', ({ old }) => {
      mkdirSync(old)
      writeFileSync(join(old, 'Han-ul.exe'), 'previous')
    })
    expectVersion('new')
  })

  test('the short recovery command reads the saved arguments and rolls back', async () => {
    const { log, expectVersion } = await replaceScenario('recover', ({ live, next, old, key, state }) => {
      beginSwap(old)
      move(join(live, 'version.txt'), join(old, 'version.txt'))
      move(join(next, 'version.txt'), join(live, 'version.txt'))
      writeFileSync(state + '.recovery', utf16([live, '2', key, '0', ''].join('\r\n')))
    }, '--recover=1')
    assert.match(log, /Interrupted replacement/)
    assert.match(log, /previous version launch skipped/)
    expectVersion('old')
  })

  test('recovery uses the stored restart choice when rolling back', async () => {
    const { log, expectVersion } = await replaceScenario('resume-restart', ({ old, live, key, state }) => {
      beginSwap(old)
      writeFileSync(state + '.recovery', utf16([live, '2', key, '1', ''].join('\r\n')))
    }, '--recover=1')
    assert.match(log, /previous version launch requested/)
    expectVersion('old')
  })

  test('registration write failure leaves the old files and version in place', async () => {
    const { log, files, status } = await replaceScenario('reg-write', ({ key }) => denyProbeWrites(key))
    assert.match(log, /Updating the uninstall registration failed[\s\S]*previous installation restored/)
    assert.equal(status.phase, 'recovery')
    assert.equal(files.exe, 'old')
    assert.equal(files.displayVersion, '1')
  })

  test('the logged recovery command replays the saved arguments after a failed rollback', async () => {
    const { expectVersion } = await replaceScenario('replay', ({ key, logFile, state, live }) => {
      const release = denyProbeWrites(key)
      return async () => {
        release()
        assert.equal(readState(state).phase, 'recovery')
        assert.deepEqual(readFileSync(state + '.recovery', 'utf16le').split('\r\n'), [live, '2', key, '0', ''])
        const command = [...readUtf16(logFile).matchAll(/recovery registered: (.*)/g)].at(-1)![1]
        assert.ok(command.length <= 260)
        const prefix = '"' + installer + '" '
        assert.ok(command.startsWith(prefix))
        const args = command.slice(prefix.length).match(/(?:[^\s"]|"[^"]*")+/g)!
        assert.ok(args.includes('--probe'))
        assert.equal(await runInstaller(args), 1)
        assert.equal(existsSync(state + '.recovery'), false)
      }
    })
    expectVersion('old')
  })

  test('a failed DisplayVersion restore keeps the new files and the backup', async () => {
    const { status, files } = await replaceScenario('reg-restore', paths => {
      committed(paths)
      writeFileSync(join(paths.live, 'Han-ul.exe'), 'invalid executable')
      return denyProbeWrites(paths.key)
    }, '--restart')
    assert.match(status.reason, /Restoring DisplayVersion failed/)
    assert.equal(status.phase, 'recovery')
    assert.equal(files.version, 'new')
    assert.equal(files.displayVersion, '2')
    assert.equal(files.old, true)
  })

  test('a change list that cannot be written stops the replacement', async () => {
    const { status, files } = await replaceScenario('list-write', ({ next }) => {
      const list = join(next, changesFile)
      writeFileSync(list, '')
      return holdFile(list, 0)
    })
    assert.match(status.reason, /Writing the change list failed/)
    assert.equal(files.exe, 'old')
    assert.equal(files.displayVersion, '1')
  })

  test('a recovery argument write failure stops before moving any file', async () => {
    const { status, files } = await replaceScenario('args-fail', ({ state }) => {
      mkdirSync(state + '.recovery')
    })
    assert.match(status.reason, /Saving recovery arguments failed/)
    assert.equal(files.exe, 'old')
    assert.equal(files.displayVersion, '1')
  })

  test('an overlong recovery command stops before moving any file', async () => {
    const { status, files } = await replaceScenario('long-' + 'a'.repeat(70), () => {})
    assert.match(status.reason, /Registering recovery failed/)
    assert.equal(files.exe, 'old')
    assert.equal(files.displayVersion, '1')
  })

  test('a backup left by a finished update is removed first', async () => {
    const { log, expectVersion } = await replaceScenario('leftover', ({ old }) => {
      beginSwap(old, '1')
      writeFileSync(join(old, 'version.txt'), 'older')
    })
    assert.match(log, /previous backup removed: version=1/)
    expectVersion('new')
  })
  test('an unfinished backup of another version is kept and the update stops', async () => {
    const { status, code, files } = await replaceScenario('foreign', ({ old }) => beginSwap(old, '9'))
    assert.match(status.reason, /Previous backup already exists/)
    assert.deepEqual({ code, old: files.old, version: files.version }, { code: 1, old: true, version: 'old' })
  })
})

// 프로세스 목록에 있던 한울이 확인 전에 끝나고 핸들만 남은 상황: 목록을 읽은 뒤 새 프로세스(목록의 끝)까지 가기 전에 끝낸다.
// 그 상황이 만들어졌는지는 교체 로그로 확인한다. 시각을 맞춰야 하므로 동시에 도는 시험과 섞지 않는다.
test('an ended Han-ul whose handle is still open is not reported as running', { skip: noProbe, timeout: 60_000 }, async () => {
  let child = 0
  const { log, expectVersion } = await replaceScenario('ended-handle', async ({ live, logFile }) => {
    const tree = await processTree(live, '')
    child = tree.child
    await tree.endParent()
    const stop = onLog(logFile, 'registration check complete', () => { setTimeout(tree.release, 50) })
    return async () => { stop(); await tree.close() }
  })
  assert.match(log, new RegExp(`process ${child} already exited`))
  expectVersion('new')
})

// 5초 안에 잠금을 풀어야 하므로 동시에 도는 시험과 섞지 않는다.
test('a changed file held for a moment is retried once', { skip: noProbe, timeout: 60_000 }, async () => {
  const { log, expectVersion } = await replaceScenario('brief-lock', ({ live, logFile }) => {
    const release = holdFile(join(live, 'Han-ul.exe'))
    const timer = setInterval(() => {
      if (existsSync(logFile) && readUtf16(logFile).includes('retrying in 5 seconds')) { clearInterval(timer); release() }
    }, 100)
    return () => clearInterval(timer)
  })
  assert.match(log, /file in use, retrying in 5 seconds: win32=32 .*Han-ul\.exe[\s\S]*retry moved: .*Han-ul\.exe/)
  expectVersion('new')
})

test('staging lists the changed files and the replacement uses that list',
  { skip: noProbe, timeout: 180_000 }, async () => {
    mkdirSync(resolve('../probe'), { recursive: true })
    const base = mkdtempSync(resolve('../probe/한글 공백 미리 설치-'))
    const live = join(base, 'Han-ul')
    const next = live + '.new'
    let key = ''
    try {
      // 첫 미리 설치 결과를 현재 설치본으로 쓰면 두 번째 미리 설치와 파일이 같다.
      assert.equal(await runInstaller(['/S', '--probe', `--stage="${next}"`]), 0)
      renameSync(next, live)
      writeFileSync(join(live, 'resources', 'app.asar'), 'old asar')
      writeFileSync(join(live, 'removed.txt'), 'removed')
      const started = performance.now()
      assert.equal(await runInstaller(['/S', '--probe', `--stage="${next}"`]), 0)
      const staged = Math.round(performance.now() - started)
      const lines = readFileSync(join(next, changesFile)).toString('utf16le').split('\r\n')
      assert.equal(lines[0], version)
      assert.deepEqual(lines.slice(2).sort(), ['', `D|${changesFile}`, 'D|hanul-stage-version', 'D|removed.txt', 'E', 'R|resources\\app.asar'].sort())
      key = probeRegistration(live)
      const state = join(base, 'staged.json')
      writeFileSync(state, JSON.stringify({ installDir: live, registryKey: key, version, phase: 'ready', reason: '', installerPath: installer }))
      const code = await runInstaller(replaceArgs(state, live, key).map(arg => arg === '--version="2"' ? `--version="${version}"` : arg))
      const log = readUtf16(join(base, 'replace-install.log'))
      assert.equal(code, 0, log)
      assert.match(log, /changes: replace=1 delete=3/)
      assert.doesNotMatch(log, /change list missing/)
      assert.ok(statSync(join(live, 'resources', 'app.asar')).size > 1000)
      for (const file of ['removed.txt', changesFile, 'hanul-stage-version']) assert.equal(existsSync(join(live, file)), false, file)
      console.log(log)
      console.log(`second staging ${staged}ms`)
    } finally {
      if (key) reg('delete', 'HKCU\\' + key, '/f')
      clean(base)
    }
  })

test('Electron starts the replacement installer, exits, and the installer replaces and restarts without any window',
  { skip: process.platform !== 'win32' ? true : noInstaller, timeout: 120_000 }, async t => {
    mkdirSync(resolve('../probe'), { recursive: true })
    const base = mkdtempSync(resolve('../probe/한글 공백 교체 시험-'))
    const dist = dirname(require('electron') as string)
    const live = join(base, 'Han-ul')
    const next = live + '.new'
    const updater = join(base, '업데이트 도우미')
    const stateFile = join(updater, 'staged.json')
    const resultFile = join(base, 'result.json')
    const restartedFile = join(base, 'restarted.json')
    const entry = join(base, 'probe.cjs')
    const logFile = join(updater, 'replace-install.log')
    const linkDist = (to: string) => {
      const copy = (from: string, target: string) => {
        mkdirSync(target, { recursive: true })
        for (const item of readdirSync(from, { withFileTypes: true })) {
          if (item.isDirectory()) copy(join(from, item.name), join(target, item.name))
          else if (item.name === 'electron.exe') copyFileSync(join(from, item.name), join(target, 'Han-ul.exe'))
          else linkSync(join(from, item.name), join(target, item.name))
        }
      }
      copy(dist, to)
    }
    // Wait for the probe and its Electron children, including a rollback launch. An ending process no longer has a readable path.
    const waitForProbe = () => {
      const wait = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-Process -Name Han-ul -ErrorAction SilentlyContinue | Where-Object { !$_.Path -or $_.Path -eq $env:HANUL_PROBE_EXE } | Wait-Process'],
        { windowsHide: true, env: { ...process.env, HANUL_PROBE_EXE: join(live, 'Han-ul.exe') } })
      assert.equal(wait.status, 0, wait.stderr.toString())
    }
    let key = ''
    try {
      linkDist(live)
      linkDist(next)
      copyFileSync(join(process.env.SystemRoot!, 'System32', 'where.exe'), join(next, 'Uninstall Han-ul.exe'))
      const restartedApp = join(next, 'resources', 'app')
      mkdirSync(restartedApp, { recursive: true })
      writeFileSync(join(restartedApp, 'package.json'), JSON.stringify({ name: 'hanul-restart-probe', main: 'index.js' }))
      writeFileSync(join(restartedApp, 'index.js'), `
const { app, BrowserWindow } = require('electron')
app.setPath('userData', ${JSON.stringify(join(base, 'restarted-userdata'))})
app.whenReady().then(async () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const asar = ${JSON.stringify(probeAsar ?? null)}
  let phase
  let visible
  if (asar) {
    const chunks = path.join(asar, 'out/main/chunks')
    const wrapper = fs.readdirSync(chunks).find(name => /^staged-.*\.js$/.test(name))
    const createWorker = require(path.join(chunks, wrapper)).default
    const reader = createWorker({ workerData: {
      file: ${JSON.stringify(stateFile)}, probeFolder: ${JSON.stringify(updater)}
    } })
    const read = new Promise((resolve, reject) => {
      reader.once('message', ({ state }) => resolve(state.phase))
      reader.once('error', reject)
      reader.once('exit', code => reject(new Error('reader exited ' + code)))
    })
    const win = new BrowserWindow({ show: false })
    const shown = new Promise(resolve => win.once('ready-to-show', () => { win.show(); resolve(win.isVisible()) }))
    await win.loadURL('data:text/html,Han-ul restart probe')
    ;[phase, visible] = await Promise.all([read, shown])
  }
  fs.writeFileSync(${JSON.stringify(restartedFile)}, JSON.stringify({ updated: process.argv.includes('--updated'), exe: process.execPath, pid: process.pid, phase, visible }))
  app.quit()
}).catch(error => { console.error(error); app.exit(1) })
`)
      mkdirSync(updater)
      key = probeRegistration(live)
      writeFileSync(stateFile, JSON.stringify({ installDir: live, registryKey: key, version: '2', phase: 'ready', reason: '', installerPath: installer }))
      // 설치 파일이 한울(시작한 프로세스) 종료를 기다리는 동안 그 프로세스의 창·자식(콘솔 등)을 센다.
      const inspect = `
Add-Type -Namespace Probe -Name Win -MemberDefinition @'
public delegate bool EnumProc(System.IntPtr hwnd, System.IntPtr lParam);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, System.IntPtr lParam);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hwnd, out uint pid);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr hwnd);
'@
$installer = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:HANUL_INSTALLER }
$ids = @($installer | ForEach-Object { [uint32]$_.ProcessId })
$script:windows = 0; $script:visible = 0
[Probe.Win]::EnumWindows({ param($h, $l) $id = [uint32]0; [void][Probe.Win]::GetWindowThreadProcessId($h, [ref]$id)
  if ($ids -contains $id) { $script:windows++; if ([Probe.Win]::IsWindowVisible($h)) { $script:visible++ } }; $true }, [IntPtr]::Zero) | Out-Null
$processes = @(Get-CimInstance Win32_Process)
$children = @($processes | Where-Object { $ids -contains $_.ParentProcessId })
# 설치 파일이 하위 프로세스를 가려내는 기준: 명령줄이 "<실행 파일>" --type= 으로 시작한다.
$electron = @($processes | Where-Object { $_.ParentProcessId -eq $env:HANUL_MAIN_PID -and $_.ExecutablePath -eq $env:HANUL_MAIN_EXE })
$typed = @($electron | Where-Object { ([string]$_.CommandLine).StartsWith('"' + $env:HANUL_MAIN_EXE + '" --type=') })
@{ installers = $ids.Count; windows = $script:windows; visible = $script:visible; children = @($children | ForEach-Object { $_.Name }); electron = $electron.Count -gt 0; typed = $typed.Count -eq $electron.Count } | ConvertTo-Json -Compress
`
      writeFileSync(entry, `
const { app } = require('electron')
const { existsSync, readFileSync, watch, writeFileSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
require(${JSON.stringify(require.resolve('tsx/cjs'))})
const { launchReplacement } = require(${JSON.stringify(resolve('src/main/updateWindows/staged.ts'))})
app.setPath('userData', ${JSON.stringify(join(base, 'userdata'))})
const logFile = ${JSON.stringify(logFile)}
const waiting = () => existsSync(logFile) && /wait start/.test(readFileSync(logFile).subarray(2).toString('utf16le'))
app.whenReady().then(async () => {
  const reached = new Promise(resolve => {
    const watcher = watch(${JSON.stringify(updater)}, () => { if (waiting()) { watcher.close(); resolve() } })
  })
  await launchReplacement(true, true, ${JSON.stringify(updater)}, true)
  if (!waiting()) await reached
  const inspected = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ${JSON.stringify(inspect)}],
    { windowsHide: true, encoding: 'utf8', env: { ...process.env, HANUL_INSTALLER: ${JSON.stringify(installer)}, HANUL_MAIN_PID: String(process.pid), HANUL_MAIN_EXE: process.execPath } })
  const children = app.getAppMetrics().map(({ pid, type }) => ({ pid, type }))
  writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({
    pid: process.pid, exe: process.execPath, children, confirmed: true, inspected: inspected.stdout.trim(), error: inspected.stderr
  }))
  app.quit()
}).catch(error => { console.error(error); app.exit(1) })
`)
      const restarted = new Promise<void>((resolve, reject) => {
        // 다시 켜진 앱의 기록과 교체 로그의 끝은 다른 폴더에 어느 순서로든 쓰인다.
        const timer = setInterval(() => {
          if (!existsSync(logFile)) return
          const log = readUtf16(logFile)
          if (/replacement finished: exit=[1-9]/.test(log)) {
            clearInterval(timer)
            reject(new Error(log))
          } else if (existsSync(restartedFile) && /replacement finished: exit=0/.test(log)) {
            clearInterval(timer)
            resolve()
          }
        }, 100)
        t.signal.addEventListener('abort', () => { clearInterval(timer); reject(t.signal.reason) }, { once: true })
      })
      const started = performance.now()
      const parent = spawnSync(join(live, 'Han-ul.exe'), [entry], { windowsHide: true, encoding: 'utf8', timeout: 60_000 })
      const parentExited = Math.round(performance.now() - started)
      assert.equal(parent.status, 0, parent.error?.message + '\n' + parent.stderr)
      const result = JSON.parse(readFileSync(resultFile, 'utf8'))
      assert.equal(result.exe, join(live, 'Han-ul.exe'))
      assert.equal(result.confirmed, true)
      const inspected = JSON.parse(result.inspected || '{}')
      assert.deepEqual(inspected, { installers: 1, windows: 0, visible: 0, children: [], electron: true, typed: true }, result.error)
      await restarted
      const log = readUtf16(logFile)
      assert.ok(log.includes(`process ${result.pid} wait complete: result=0`))
      assert.ok(log.includes('process scan complete: found=0'))
      const status = readState(stateFile)
      assert.equal(status.phase, 'complete', status.reason + '\n' + log)
      assert.doesNotMatch(log, /state save failed/)
      assert.match(log, /wait start[\s\S]*initiator exited[\s\S]*files replaced[\s\S]*committed[\s\S]*launch complete[\s\S]*complete/)
      const relaunched = JSON.parse(readFileSync(restartedFile, 'utf8'))
      assert.deepEqual({ updated: relaunched.updated, exe: relaunched.exe }, { updated: true, exe: join(live, 'Han-ul.exe') })
      if (probeAsar) assert.deepEqual({ phase: relaunched.phase, visible: relaunched.visible }, { phase: 'complete', visible: true })
      assert.equal(existsSync(live + '.old'), false)
      assert.equal(existsSync(join(live, 'resources', 'app', 'index.js')), true)
      assert.equal(regValue(key, 'DisplayVersion'), '2')
      console.log(log)
      console.log(`parent exited ${parentExited}ms, replaced and restarted ${Math.round(performance.now() - started)}ms`)
    } finally {
      waitForProbe()
      if (key) reg('delete', 'HKCU\\' + key, '/f')
      try { clean(base) }
      catch (error) {
        // Keep the installer's original result visible if cleanup also fails.
        if (existsSync(logFile)) console.error(readUtf16(logFile))
        throw error
      }
    }
  })
