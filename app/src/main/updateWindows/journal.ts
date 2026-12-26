import { renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import koffi from 'koffi'

const windowsJournal = () => {
  const kernel = koffi.load('kernel32.dll')
  return {
    createMutex: kernel.func('void * __stdcall CreateMutexW(void *, int, str16)'),
    tryLock: kernel.func('uint32_t __stdcall WaitForSingleObject(void *, uint32_t)'),
    release: kernel.func('int __stdcall ReleaseMutex(void *)'),
    close: kernel.func('int __stdcall CloseHandle(void *)'),
    lastError: kernel.func('uint32_t __stdcall GetLastError()')
  }
}
let api: ReturnType<typeof windowsJournal> | undefined
const windows = () => api ??= windowsJournal()

export function withJournalLock<T>(action: () => T, probeFolder?: string, wait = false): T | undefined {
  const { createMutex, tryLock, release, close, lastError } = windows()
  const name = 'Local\\HanulStagedUpdate' + (probeFolder ? '-' + basename(probeFolder) : '')
  const mutex = createMutex(null, 0, name)
  if (!mutex) throw new Error('Update state mutex creation failed: ' + lastError())
  try {
    const result = tryLock(mutex, wait ? 0xffffffff : 0)
    if (result === 258) return undefined
    if (result !== 0 && result !== 128) throw new Error('Update state mutex acquisition failed: ' + lastError())
    try { return action() } finally { release(mutex) }
  } finally { close(mutex) }
}

export function replaceJournal(file: string, contents: string): void {
  const temporary = file + '.tmp'
  try {
    writeFileSync(temporary, contents)
    renameSync(temporary, file)
  } catch (error) {
    try { unlinkSync(temporary) }
    catch (cleanup) {
      if ((cleanup as NodeJS.ErrnoException).code !== 'ENOENT') throw new AggregateError([error, cleanup])
    }
    throw error
  }
}
