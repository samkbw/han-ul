// One Han-ul per user data folder: a second instance would reopen the same DB and stop running tasks.
type LockApp = {
  requestSingleInstanceLock(): boolean
  exit(code: number): void
  on(event: 'second-instance', listener: (event: unknown, argv: string[], workingDirectory?: string) => void): unknown
}

export const LOCK_NOT_ACQUIRED_EXIT = 3

/** Returns false (after exiting) when another instance holds the lock; otherwise later launches call showWindow (bring the existing window to the front). */
export function claimSingleInstance(app: LockApp, showWindow: (argv: string[], workingDirectory: string) => void, info: (message: string) => void): boolean {
  if (!app.requestSingleInstanceLock()) {
    info('single-instance lock not acquired; another Han-ul is running - quitting')
    app.exit(LOCK_NOT_ACQUIRED_EXIT)
    return false
  }
  app.on('second-instance', (_event, argv, workingDirectory) => {
    info('second instance started')
    showWindow(argv ?? [], workingDirectory ?? '')
  })
  return true
}
