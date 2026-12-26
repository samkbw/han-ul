// 탐색기·열린 편집기·파일 탭의 Git 상태 색: git status porcelain v1 두 글자를 색 종류로 나눈다.
export type GitKind = 'modified' | 'added' | 'deleted' | 'ignored'

/** 두 글자 상태 → 색 종류. 충돌(U)은 수정, 그다음 삭제·새 파일·수정 순. */
export function gitKind(status?: string): GitKind | undefined {
  if (!status) return
  if (status === '!!') return 'ignored'
  if (status === '??') return 'added'
  if (status.includes('U') || status === 'AA' || status === 'DD') return 'modified'
  if (status.includes('D')) return 'deleted'
  if (status.includes('A')) return 'added'
  if (/[MRCT]/.test(status)) return 'modified'
}

/** 파일·폴더의 색 종류: 무시된 폴더 안은 모두 무시됨으로 본다. */
export function gitKindOf(marks: ReadonlyMap<string, string> | undefined, rel?: string): GitKind | undefined {
  if (!marks || !rel) return
  const own = gitKind(marks.get(rel))
  if (own) return own
  for (let i = rel.lastIndexOf('/'); i > 0; i = rel.lastIndexOf('/', i - 1))
    if (marks.get(rel.slice(0, i)) === '!!') return 'ignored'
}

/** 안에 바뀐 파일(무시됨 제외)이 있는 폴더 목록 */
export function changedDirs(marks: ReadonlyMap<string, string> | undefined): Set<string> {
  const dirs = new Set<string>()
  if (marks) for (const [rel, status] of marks) {
    if (status === '!!' || !gitKind(status)) continue
    for (let i = rel.lastIndexOf('/'); i > 0; i = rel.lastIndexOf('/', i - 1)) dirs.add(rel.slice(0, i))
  }
  return dirs
}

/** 소스 제어 목록용: 무시됨(!!)을 뺀 변경만 */
export const gitChanges = (marks: ReadonlyMap<string, string>): [string, string][] => [...marks].filter(([, status]) => status !== '!!')

// 인덱스나 HEAD 변경은 파일 감시기에서 오지 않으므로 열린 diff에 새로 읽도록 알린다.
export const gitStatusUpdates = new EventTarget()

export type GitEntry = { path: string; letter: string; kind: GitKind }

/** Git 메뉴 목록: 두 글자(인덱스·작업 트리)를 스테이징된 변경·변경으로 나눈다. 무시됨 제외, 충돌(U)은 변경 쪽. */
export function gitSections(marks: Iterable<readonly [string, string]>): { staged: GitEntry[]; changes: GitEntry[] } {
  const staged: GitEntry[] = [], changes: GitEntry[] = []
  for (const [path, status] of marks) {
    if (status === '!!') continue
    if (status === '??') { changes.push({ path, letter: 'U', kind: 'added' }); continue }
    const conflict = status.includes('U') || status === 'AA' || status === 'DD'
    const [x, y] = status
    if (conflict) { changes.push({ path, letter: '!', kind: 'modified' }); continue }
    const index = gitKind(`${x} `), work = gitKind(` ${y}`)
    if (x !== ' ' && index) staged.push({ path, letter: x, kind: index })
    if (y !== ' ' && work) changes.push({ path, letter: y, kind: work })
  }
  return { staged, changes }
}

/** 같은 이름이 둘 이상일 때만 경로를 보여 줄 이름 목록 */
export function duplicateNames(entries: readonly GitEntry[]): Set<string> {
  const seen = new Set<string>(), dup = new Set<string>()
  for (const { path } of entries) { const name = path.slice(path.lastIndexOf('/') + 1); (seen.has(name) ? dup : seen).add(name) }
  return dup
}
