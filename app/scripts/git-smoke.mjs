import { GitClones } from '../src/main/projects/git.ts'
import { mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { closeChildren } from '../src/main/adapters/process.ts'
const folder = fileURLToPath(new URL('./git-smoke-work', import.meta.url))
mkdirSync(folder, { recursive: true })
let finish
const done = new Promise(resolve => { finish = resolve })
const git = new GitClones(event => { console.log(JSON.stringify(event)); if (event.done) finish(event) }, (name, path) => ({ id: 'real-clone', name, path, createdAt: Date.now(), lastOpenedAt: Date.now() }))
let timer
try {
  if (!await git.available()) throw new Error('Git 설치 확인 실패')
  git.start('https://github.com/octocat/Hello-World.git', folder)
  const event = await Promise.race([done, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('60초 초과')), 60000) })])
  if (event.error || !event.project) throw new Error(event.error ?? '프로젝트 등록 실패')
  console.log('REAL_GIT_PASS')
} finally { clearTimeout(timer); await git.close(); await closeChildren(); await rm(folder, { recursive: true, force: true }) }
