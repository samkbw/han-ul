import type { ProgressCard } from '../progress'
import type { ActivityDiff } from '@shared/ipc-types'

export type DiffLine = { kind: 'add' | 'del' | 'ctx'; text: string }
export type DiffFile = { path: string; lines: DiffLine[] }

const prefixed = (text: string, kind: 'add' | 'del'): DiffLine[] => text.split('\n').map(line => ({ kind, text: `${kind === 'add' ? '+' : '-'}${line}` }))
const patchLine = (text: string): DiffLine => ({ kind: text.startsWith('+') ? 'add' : text.startsWith('-') ? 'del' : 'ctx', text })

export function activityDiffFiles(diffs: ActivityDiff[]): DiffFile[] {
  return diffs.map(({ path, text, format }) => {
    const body = text.replace(/\r\n/g, '\n').replace(/\n$/, '')
    const lines = !text ? [] : format === 'patch' ? body.split('\n').map(patchLine) : prefixed(body, format === 'added' ? 'add' : 'del')
    return { path, lines }
  })
}

/** card.diffs 값(Claude Edit/Write 형식, Codex unified diff)을 파일별 줄 목록으로 나눈다. */
export function parseDiffs(diffs: ProgressCard['diffs']): DiffFile[] {
  const files: DiffFile[] = []
  for (const text of Object.values(diffs ?? {})) {
    if (!text) continue
    const claude = /^file_path: (.*)\n(?:old_string:\n([\s\S]*?)\nnew_string:\n([\s\S]*)|content:\n([\s\S]*))$/.exec(text)
    if (claude) {
      const [, path, oldText, newText, content] = claude
      files.push({ path, lines: content !== undefined ? prefixed(content, 'add') : [...prefixed(oldText, 'del'), ...prefixed(newText, 'add')] })
      continue
    }
    let file: DiffFile | undefined
    for (const line of text.split('\n')) {
      const head = /^diff --git a\/(.*) b\/(.*)$/.exec(line)
      if (head) { file = { path: head[2], lines: [] }; files.push(file); continue }
      if (!file) { file = { path: '(변경)', lines: [] }; files.push(file) }
      if (line.startsWith('+++ ') || line.startsWith('--- ')) {
        if (line.startsWith('+++ ') && file.path === '(변경)') file.path = line.slice(4).replace(/^b\//, '')
        continue
      }
      if (/^(index |new file mode|deleted file mode|similarity |rename )/.test(line)) continue
      file.lines.push(patchLine(line))
    }
  }
  return files
}

/** 진행 카드 안의 바뀐 파일 목록. 펼치면 diff(추가 녹색·삭제 빨강)를 보인다. */
export function ProgressDiffs({ card, diffs }: { card?: ProgressCard; diffs?: ActivityDiff[] }) {
  const files = diffs ? activityDiffFiles(diffs) : parseDiffs(card?.diffs)
  if (!files.length) return null
  if (card) console.debug('[progress-diff] render', card.id, files.length)
  return <div className="progress-diffs">
    <div className="muted">바뀐 파일 {files.length}개</div>
    {files.map(({ path, lines }, i) => lines.length
      ? <details key={`${path}-${i}`} className="progress-detail progress-diff">
        <summary title={path}>{path}</summary>
        <pre>{lines.map((line, j) => <span key={j} className={`diff-line diff-${line.kind}`}>{line.text}{'\n'}</span>)}</pre>
      </details>
      : <div key={`${path}-${i}`} title={path}>{path}</div>)}
  </div>
}
