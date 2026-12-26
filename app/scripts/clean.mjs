// 다시 빌드 전 생성물과 이전 버전 설치 파일만 지운다(설치 파일은 GitHub 릴리스에 남는다). Node 24.13의 한글 경로 오류를 피하기 위해 비동기 rm을 쓴다.
import { readFile, readdir, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const started = performance.now()
const output = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'out')
console.info('[다시 빌드] 이전 출력 정리 시작')
await rm(output, { recursive: true, force: true })
const app = dirname(output), dist = resolve(app, 'dist')
const { version } = JSON.parse(await readFile(resolve(app, 'package.json'), 'utf8'))
const current = `han-ul-setup-${version}.exe`
const names = await readdir(dist).catch(error => { if (error.code === 'ENOENT') return []; throw error })
for (const name of names.filter(name => /^han-ul-setup-.+\.exe(\.blockmap)?$/.test(name) && name !== current && name !== current + '.blockmap')) {
  await rm(resolve(dist, name))
  console.info(`[다시 빌드] 이전 설치 파일 삭제 ${name}`)
}
console.info(`[다시 빌드] 이전 출력 정리 완료 ${Math.round(performance.now() - started)}ms`)
