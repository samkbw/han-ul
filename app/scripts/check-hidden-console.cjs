require('tsx/cjs')
const { app } = require('electron')
const { spawn } = require('node:child_process')
const assert = require('node:assert/strict')
const { hiddenConsoleOptions, hiddenConsoleBootstrap, ensureHiddenConsole } = require('../src/main/adapters/console.ts')
async function check(executable, args, env) {
  const child = spawn(executable, args, hiddenConsoleOptions({ env, stdio: 'pipe' }))
  let output = '', errors = ''
  child.stdout.on('data', data => { output += data })
  child.stderr.on('data', data => { errors += data })
  const code = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject) })
  assert.equal(code, 0, errors)
  assert.match(output, /HAN_UL_CONSOLE_OK/)
  console.log('PASS', executable, JSON.stringify(output.trim()))
}
app.whenReady().then(async () => {
  try {
    ensureHiddenConsole()
    await check('cmd.exe', ['/d', '/s', '/c', 'powershell.exe -NoProfile -Command Write-Output HAN_UL_CONSOLE_OK'])
    const source = `${hiddenConsoleBootstrap()}\nconst c = require('node:child_process').spawn('powershell.exe', ['-NoProfile', '-Command', 'cmd /d /c echo HAN_UL_CONSOLE_OK']); c.stdout.pipe(process.stdout); c.stderr.pipe(process.stderr); c.on('exit', code => process.exitCode = code);`
    await check(process.execPath, ['-e', source], { ...process.env, ELECTRON_RUN_AS_NODE: '1' })
  } catch (error) { console.error(error.stack); process.exitCode = 1 }
  app.quit()
})
