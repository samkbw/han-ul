import './helpers/i18n'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { importInstallLog } from '../src/main/update'
import { log } from '../src/main/log'

test('only a requested restart opens the update installer page and relaunches Han-ul', () => {
  const source = readFileSync(resolve('build/installer.nsh'), 'utf8')
  const init = /!macro customInit\s+([\s\S]*?)!macroend/.exec(source)![1]
  const install = /!macro customInstall\s+([\s\S]*?)!macroend/.exec(source)![1]
  const page = /Function HanulInstallPreflightOnPage\s+([\s\S]*?)FunctionEnd/.exec(source)![1]
  assert.match(init, /\$\{If\} \$\{isUpdated\}\s+\$\{AndIf\} \$\{isForceRun\}\s+SetSilent normal/)
  assert.match(install, /\$\{If\} \$\{isUpdated\}\s+\$\{AndIf\} \$\{isForceRun\}[\s\S]*?ExecShellAsUser[^\r\n]*"--updated"/)
  assert.match(install, /HideWindow\s+!insertmacro hanulInstallLog a "installer progress hidden"\s+!insertmacro hanulInstallLog a "installation complete, restarting app"\s+\$\{StdUtils\.ExecShellAsUser\}[^\r\n]*"--updated"\s+\$\{Else\}/)
  const progress = /Function HanulShowUpdateProgress\s+([\s\S]*?)FunctionEnd/.exec(source)![1]
  assert.match(page, /\$\{If\} \$\{isUpdated\}\s+Call HanulShowUpdateProgress/)
  assert.match(progress, /MUI_HEADER_TEXT "\$\(hanulUpdateTitle\)" "\$\(hanulUpdateProgress\)"[\s\S]*?installer progress shown/)
  assert.match(source, /LangString hanulUpdateTitle \$\{LANG_KOREAN\} "한울 업데이트"/)
  assert.match(source, /LangString hanulUpdateProgress \$\{LANG_KOREAN\} "새 버전을 설치하고 있습니다\. 잠시 기다려 주세요\."/)
  assert.match(source, /\$\{If\} \$\{Silent\}\s+\$\{AndIf\} \$\{isUpdated\}\s+SetErrorLevel 1\s+Quit/)
  assert.equal(source.match(/Function HanulInstallPreflight\s/g)?.length, 1)
  assert.ok(!source.includes('HanulInstallPreflightBeforePage'))
})

test('NSIS appends installation stages across processes and imports elapsed times', { skip: process.platform !== 'win32' }, async t => {
  const cache = join(process.env.LOCALAPPDATA!, 'electron-builder', 'Cache')
  const compiler = existsSync(cache) && readdirSync(cache, { recursive: true, encoding: 'utf8' })
    .find(file => /^nsis[^\\/]*[\\/].*[\\/]makensis\.exe$/i.test(file))
  if (!compiler) return t.skip('NSIS compiler not cached')

  const directory = mkdtempSync(join(tmpdir(), 'hanul-install-log-'))
  const pending = join(directory, 'han-ul-updater', 'pending')
  mkdirSync(pending, { recursive: true })
  const file = join(pending, 'hanul-install.log')
  const previousLocalAppData = process.env.LOCALAPPDATA
  const previousInfo = log.info
  const messages: string[] = []
  try {
    const installer = readFileSync(resolve('build/installer.nsh'), 'utf8')
    // Initial installs and updates record the same stage log.
    const macro = installer.slice(0, installer.indexOf('!macro preInit'))
    const native = /!macro hanulNativePreflight[\s\S]*?!macroend/.exec(installer)![0]
      .replace('${isUpdated}', '1 == 1')
    copyFileSync(resolve('build/check-install-files.ps1'), join(pending, 'check-install-files.ps1'))
    writeFileSync(join(pending, 'Han-ul.exe'), 'test')
    const compile = (name: string, steps: string) => {
      const source = join(pending, `${name}.nsi`)
      writeFileSync(source, `Unicode true\nName "log test"\nOutFile "${name}.exe"\nSilentInstall silent\nRequestExecutionLevel user\n!include LogicLib.nsh\n!define APP_EXECUTABLE_FILENAME "Han-ul.exe"\n${macro}\n${native}\nSection\nStrCpy $INSTDIR "$EXEDIR"\n${steps}\nSectionEnd\n`)
      execFileSync(join(cache, compiler), ['/V2', source], { cwd: pending, windowsHide: true })
    }
    compile('outer', '!insertmacro hanulWriteInstallLog w "installer start (test)" 1')
    compile('inner', String.raw`!insertmacro hanulWriteInstallLog a "elevated installer start" 1
!insertmacro hanulInstallLog a "preflight start"
!insertmacro hanulNativePreflight
${'${If}'} $R0 != 0
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$EXEDIR\check-install-files.ps1" "$EXEDIR\Han-ul.exe"'
  Pop $R0
  Pop $R4
  !insertmacro hanulInstallLog a "$R4"
${'${EndIf}'}
!insertmacro hanulInstallLog a "preflight end code=$R0"
${'${If}'} $R0 == 0
!insertmacro hanulInstallLog a "file replacement start (old uninstall and extraction)"
!insertmacro hanulInstallLog a "file replacement complete"
!insertmacro hanulInstallLog a "installation complete, restarting app"
${'${EndIf}'}`)
    writeFileSync(file, 'stale log\r\n', 'utf16le')
    const launchTimes: number[] = []
    for (const name of ['outer', 'inner']) {
      launchTimes.push(Date.now())
      execFileSync(join(pending, `${name}.exe`), [], { windowsHide: true })
    }

    process.env.LOCALAPPDATA = directory
    log.info = (module, message) => { if (module === 'update-install') messages.push(message) }
    importInstallLog()
    const timestamps = messages.map(line => {
      const entry = /^\d+ ms \| (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) \| /.exec(line)
      assert.ok(entry, line)
      const timestamp = Date.parse(entry[1])
      assert.ok(timestamp >= launchTimes[0] - 20 && timestamp <= Date.now())
      return timestamp
    })
    for (const [index, launchTime] of launchTimes.entries()) {
      const created = Date.parse(/ \| process created=(.+)$/.exec(messages[index])![1])
      assert.ok(created >= launchTime - 20 && created <= timestamps[index])
    }
    assert.deepEqual(messages.map(line => line.replace(/^\d+ ms \| [^|]+ \| /, '').replace(/ \| process created=.+$/, '')), [
      'installer start (test)', 'elevated installer start', 'preflight start',
      'initiator wait complete', 'process scan complete', 'file lock check complete', 'preflight end code=0',
      'file replacement start (old uninstall and extraction)', 'file replacement complete', 'installation complete, restarting app'
    ])
    const times = messages.map(line => Number(/^\d+/.exec(line)?.[0]))
    assert.equal(times[0], 0)
    assert.ok(times.every((time, index) => index === 0 || time >= times[index - 1]))
    assert.ok(times[6] >= times[2])
    t.diagnostic(`Native preflight: ${times[6] - times[2]}ms (wait ${times[3] - times[2]}ms, process scan ${times[4] - times[3]}ms, file lock ${times[5] - times[4]}ms)`)
    assert.ok(!existsSync(file))

    messages.length = 0
    writeFileSync(file, '100 ms | installer start (old)\r\n120 ms | installation complete\r\n', 'utf16le')
    importInstallLog()
    assert.deepEqual(messages, ['0 ms | installer start (old)', '20 ms | installation complete'])

    const inner = join(pending, 'inner.exe')
    const executable = join(pending, 'Han-ul.exe')
    const runInner = () => {
      execFileSync(inner, [], { windowsHide: true })
      return readFileSync(file, 'utf16le')
    }
    // Hold the executable open exclusively from another process.
    const psPath = (path: string) => `'${path.replaceAll("'", "''")}'`
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$file = [IO.File]::Open(${psPath(executable)}, 'Open', 'Write', 'None'); try { Start-Process -FilePath ${psPath(inner)} -Wait } finally { $file.Dispose() }`
    ], { windowsHide: true })
    assert.match(readFileSync(file, 'utf16le'), /preflight end code=12/)
    unlinkSync(file)

    copyFileSync(process.execPath, executable)
    for (const [args, code] of [[[], 10], [[join(pending, 'hanul-mcp.cjs')], 11]] as const) {
      const child = spawn(executable, ['-e', 'setInterval(() => {}, 1000)', '--', ...args], { windowsHide: true, stdio: 'ignore' })
      const exited = once(child, 'exit')
      try {
        assert.match(runInner(), new RegExp(`preflight end code=${code}`))
      } finally {
        child.kill()
        await exited
        if (existsSync(file)) unlinkSync(file)
      }
    }
    const initiator = spawn(executable, ['-e', 'setTimeout(() => {}, 3000)'], { windowsHide: true, stdio: 'ignore' })
    const exited = once(initiator, 'exit')
    const marker = `${inner}.hanul-exit`
    try {
      writeFileSync(marker, String(initiator.pid))
      assert.match(runInner(), /preflight end code=0/)
      assert.ok(!existsSync(marker))
      const waitLog = readFileSync(file, 'utf16le')
      assert.match(waitLog, /initiator wait complete\r?\n\d+ ms \| [^|]+ \| process scan complete/)
      const start = Number(/(\d+) ms \| [^|]+ \| preflight start/.exec(waitLog)![1])
      const end = Number(/(\d+) ms \| [^|]+ \| initiator wait complete/.exec(waitLog)![1])
      t.diagnostic(`Native initiating-process wait: ${end - start}ms`)
    } finally {
      initiator.kill()
      await exited
    }
  } finally {
    log.info = previousInfo
    process.env.LOCALAPPDATA = previousLocalAppData
    rmSync(directory, { recursive: true, force: true })
  }
})

test('preflight records stage timings without changing its exit result', { skip: process.platform !== 'win32' }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'hanul-preflight-'))
  const executable = join(directory, 'test executable.exe')
  try {
    const run = () => execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', resolve('build/check-install-files.ps1'), executable
    ], { encoding: 'utf8', windowsHide: true })

    assert.match(run(), /preflight script finished: \d+ms/)
    writeFileSync(executable, 'test')
    const output = run()
    assert.match(output, /targets checked: \d+ms/)
    assert.match(output, /initiator wait complete: \d+ms/)
    assert.match(output, /process scan complete: \d+ms/)
    assert.match(output, /preflight script finished: \d+ms/)
  } finally {
    if (existsSync(executable)) unlinkSync(executable)
    rmdirSync(directory)
  }
})
