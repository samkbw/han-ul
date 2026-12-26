import { createRequire } from 'node:module'
import type { SpawnOptions } from 'node:child_process'
import { log } from '../log'

let ready = false
export function ensureHiddenConsole(platform = process.platform, allocate = allocateConsole): void {
  if (platform !== 'win32' || ready) return
  const start = Date.now()
  allocate()
  ready = true
  log.info('adapter', `console ready ${Date.now() - start}ms`)
}

function allocateConsole(): void {
  // Loaded lazily: spawn worker threads import this module but never allocate a console themselves.
  const koffi = createRequire(__filename)('koffi') as typeof import('koffi')
  const kernel = koffi.load('kernel32.dll')
  // NO_WINDOW allocates an inheritable console session without creating a terminal window.
  const options = Buffer.alloc(12)
  options.writeUInt32LE(2, 0)
  let withOptions: ((o: Buffer, r: null) => number) | undefined
  try { withOptions = kernel.func('int32_t __stdcall AllocConsoleWithOptions(void *, void *)') } catch { /* before Windows 11 24H2 */ }
  if (withOptions) {
    const result = withOptions(options, null)
    if (result < 0) throw new Error(`AllocConsoleWithOptions failed: ${result}`)
    return
  }
  // Older Windows: allocate a normal console and hide its window at once (may flash briefly once at startup).
  if (!kernel.func('bool __stdcall AllocConsole()')()) throw new Error('AllocConsole failed')
  const hwnd = kernel.func('void * __stdcall GetConsoleWindow()')()
  if (hwnd) koffi.load('user32.dll').func('bool __stdcall ShowWindow(void *, int)')(hwnd, 0)
  log.info('adapter', 'console fallback: AllocConsole + hide')
}

export function hiddenConsoleOptions(options: SpawnOptions, platform = process.platform): SpawnOptions {
  // CREATE_NO_WINDOW discards the console session; descendants would allocate visible consoles.
  return { ...options, windowsHide: platform !== 'win32' }
}

export function hiddenConsoleBootstrap(): string {
  const modulePath = createRequire(__filename).resolve('koffi')
  // Electron in Node mode is a GUI executable and must explicitly attach to its parent's console.
  return `const kernel = require(${JSON.stringify(modulePath)}).load('kernel32.dll');
if (!kernel.func('bool __stdcall AttachConsole(uint32_t)')(0xffffffff)) throw new Error('Cannot attach CLI console');`
}
