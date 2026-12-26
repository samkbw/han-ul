// 사용자 파일용 fs: Electron 안에서는 공식 'original-fs'(asar를 폴더로 보지 않는 fs), 시험(Node)에서는 node:fs.
// Electron의 보통 fs는 .asar 파일을 폴더처럼 열고 프로세스가 끝날 때까지 잡아 두어, 한울이 켜진 동안 그 파일을 지울 수 없게 된다(2026-12-08 확인).
import type * as NodeFs from 'node:fs'
import { createRequire } from 'node:module'

export const realFs: typeof NodeFs = createRequire(__filename)(process.versions.electron ? 'original-fs' : 'node:fs')
export const realFsp = realFs.promises
