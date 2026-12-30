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

type Launch = [argv: string[], workingDirectory: string]
/** 켜지는 중에 들어온 실행 요청(두 번째 실행)을 기다렸다가, 다 켜지면(ready) 들어온 순서대로 연다 */
export function launchQueue(open: (...launch: Launch) => void, info: (message: string) => void) {
  let waiting: Launch[] | undefined = []
  return {
    request(...launch: Launch): void {
      if (!waiting) { open(...launch); return }
      waiting.push(launch)
      info('second instance before ready: waiting')
    },
    ready(): void {
      const launches = waiting ?? []
      waiting = undefined
      for (const launch of launches) open(...launch)
    }
  }
}
