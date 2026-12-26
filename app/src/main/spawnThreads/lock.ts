// Process-wide CreateProcess lock shared by every spawn thread.
// Windows: libuv makes the child's pipe ends inheritable while CreateProcess runs (bInheritHandles=TRUE).
// Two overlapping CreateProcess calls on different threads let the second child inherit the first child's
// stdout/stderr write ends, so the first child's pipes never reach EOF and 'close' waits for the second child
// (seen in the app: `claude auth status` exited but never closed while a `claude -p` was being spawned).
export type SpawnLock = <T>(run: () => T) => T

export function createLockBuffer(): SharedArrayBuffer { return new SharedArrayBuffer(4) }

export function sharedLock(buffer: SharedArrayBuffer): SpawnLock {
  const cell = new Int32Array(buffer)
  return run => {
    while (Atomics.compareExchange(cell, 0, 0, 1) !== 0) Atomics.wait(cell, 0, 1, 50)
    try { return run() } finally { Atomics.store(cell, 0, 0); Atomics.notify(cell, 0, 1) }
  }
}
