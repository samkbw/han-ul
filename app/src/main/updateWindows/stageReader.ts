import { parentPort, workerData } from 'node:worker_threads'
import { withJournalLock } from './journal'
import { readJournal, reconcileStage } from './stageState'

const { file, probeFolder, installed } = workerData as {
  file: string
  probeFolder?: string
  installed?: { dir: string, version: string }
}
try {
  const state = withJournalLock(() => installed
    ? reconcileStage(file, installed.dir, installed.version) : readJournal(file), probeFolder, true)
  parentPort!.postMessage({ state })
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  parentPort!.postMessage({ state: null })
}
