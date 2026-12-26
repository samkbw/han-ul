import { fork, spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import koffi from 'koffi'

if (process.argv.includes('--monitor')) {
  const user = koffi.load('user32.dll')
  const callback = koffi.proto('bool __stdcall EnumWindowsCallback(void * hwnd, intptr_t data)')
  const enumerate = user.func('bool __stdcall EnumWindows(EnumWindowsCallback * callback, intptr_t data)')
  const visible = user.func('bool __stdcall IsWindowVisible(void * hwnd)')
  const className = user.func('int __stdcall GetClassNameW(void * hwnd, void * text, int count)')
  const windowPid = user.func('uint32_t __stdcall GetWindowThreadProcessId(void * hwnd, _Out_ uint32_t * pid)')
  const seen = new Set(), newConsoleWindows = []
  let baseline = true, samples = 0
  const scan = () => {
    samples++
    enumerate((hwnd) => {
      if (!visible(hwnd)) return true
      const buffer = Buffer.alloc(512)
      const count = className(hwnd, buffer, 256)
      const name = buffer.toString('utf16le', 0, count * 2)
      if (!/ConsoleWindowClass|CASCADIA_HOSTING_WINDOW_CLASS|PseudoConsoleWindow/i.test(name)) return true
      const pid = [0]; windowPid(hwnd, pid)
      const key = `${pid[0]}:${name}`
      if (!seen.has(key)) {
        seen.add(key)
        if (!baseline) newConsoleWindows.push({ pid: pid[0], className: name })
      }
      return true
    }, 0)
    baseline = false
  }
  scan()
  const timer = setInterval(scan, 10)
  process.send('ready')
  process.on('message', () => {
    clearInterval(timer); scan()
    writeFileSync(new URL('./logs/visibility.json', import.meta.url), JSON.stringify({ intervalMs: 10, samples, newConsoleWindows }, null, 2))
    process.disconnect()
  })
} else {
  const monitor = fork(fileURLToPath(import.meta.url), ['--monitor'], { windowsHide: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
  await new Promise((resolve, reject) => { monitor.once('message', resolve); monitor.once('error', reject) })
  try {
    const measure = spawn(process.execPath, [fileURLToPath(new URL('./startup-measure.mjs', import.meta.url))], { windowsHide: true, stdio: 'inherit' })
    const code = await new Promise((resolve, reject) => { measure.once('exit', resolve); measure.once('error', reject) })
    process.exitCode = code ?? 1
  } finally {
    monitor.send('stop')
    await new Promise(resolve => monitor.once('exit', resolve))
  }
}
