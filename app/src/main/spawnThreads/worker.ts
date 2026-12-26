// Worker thread: performs CreateProcess off the main thread and owns its children for their lifetime.
import { parentPort, workerData } from 'node:worker_threads'
import { sharedLock } from './lock'
import { SpawnServer } from './server'
import type { Request } from './relay'

const port = parentPort!
const server = new SpawnServer(message => port.postMessage(message), sharedLock(workerData.spawnLock))
port.on('message', (request: Request) => { void server.receive(request) })
port.postMessage({ id: 0, type: 'ready' })
