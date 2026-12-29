// 프로젝트 감시 전용 프로세스(Electron utilityProcess). VS Code처럼 메인 프로세스 밖에서 감시한다.
// chokidar는 fs를 바꿔 끼울 수 없고 모든 항목을 stat하므로, Electron의 보통 fs가 .asar를 폴더로 열어 잠근다.
// 그래서 이 프로세스에서만 Electron 공식 설정 process.noAsar = true로 .asar를 일반 파일로 다룬다(코드를 다 읽은 뒤에 켠다).
import { startWatch, type WatchSignal } from './watchCore'

process.noAsar = true

type Command = { type: 'start'; key: string; root: string; since: number } | { type: 'stop'; key: string }
const port = process.parentPort
const watching = new Map<string, () => Promise<void>>()

port.on('message', async ({ data }: { data: Command }) => {
  const stop = watching.get(data.key)
  if (stop) { watching.delete(data.key); await stop().catch(() => undefined) }
  if (data.type === 'stop') { port.postMessage({ key: data.key, signal: { type: 'stopped' } }); return }
  watching.set(data.key, startWatch(data.root, (signal: WatchSignal) => port.postMessage({ key: data.key, signal }), data.since))
})
