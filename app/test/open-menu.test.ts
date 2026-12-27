import './helpers/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { t } from '../src/shared/i18n'
import { readFileSync } from 'node:fs'

const renderer = (path: string) => readFileSync(new URL(`../src/renderer/src/${path}`, import.meta.url), 'utf8')

test('고급 머리줄 열기 메뉴는 기존 파일·폴더·최근 프로젝트·복제 경로를 사용한다', () => {
  const app = renderer('App.tsx')
  const menu = renderer('components/MenuBar.tsx')
  assert.match(app, /menu=\{advanced && <MenuBar/)
  assert.match(app, /api\.invoke\('fs\.open', draftProject\)/)
  assert.match(app, /advancedTabs\.open\(draftProject, file\.absolutePath, file\.outside\)/)
  assert.match(app, /api\.invoke\('projects\.add'\)/)
  assert.match(app, /clone: \(\) => \{[^}]*setCloning\(true\)/)
  assert.match(menu, /main:newChat[\s\S]*menu:openFile'[\s\S]*menu:openFolder[\s\S]*main:recentProjects[\s\S]*menu:cloneRepository[\s\S]*menu:settings[\s\S]*onOpen\(p\)/)
  assert.deepEqual([t('main:newChat'), t('menu:openFile'), t('menu:openFolder'), t('main:recentProjects'), t('menu:cloneRepository'), t('menu:settings')],
    ['새 대화', '파일 열기…', '폴더 열기…', '최근 프로젝트', 'Git 저장소 가져오기…', '설정…'])
  assert.doesNotMatch(renderer('components/Explorer.tsx'), /onPickFile|menu:openFile|파일 열기…/)
})

test('고급 터미널 메뉴에서 프로젝트 빌드·테스트·작업을 선택한다', () => {
  const app = renderer('App.tsx')
  const menu = renderer('components/MenuBar.tsx')
  assert.match(menu, /terminal: \(\) =>[\s\S]*main:build[\s\S]*menu:rebuild[\s\S]*menu:runTest[\s\S]*menu:runTask[\s\S]*menu:configureBuild/)
  assert.deepEqual([t('main:build'), t('menu:rebuild'), t('menu:runTest'), t('menu:runTask'), t('menu:configureBuild')],
    ['빌드 실행', '다시 빌드', '테스트 작업 실행…', '작업 실행…', '기본 빌드 작업 구성…'])
  assert.match(app, /useShortcut\('build', \(\) => \{ void tasks.open\('build'\) \}, !!explorerProject\)/)
})
