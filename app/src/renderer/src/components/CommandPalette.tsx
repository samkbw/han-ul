// 입력창 위에 뜨는 '/' 명령 목록(VS Code 명령 팔레트처럼). 키보드는 입력창이 처리하고 여기서는 보여 주기·마우스 고르기만 한다.
import { useEffect, useRef } from 'react'
import type { SlashCommand } from '@shared/ipc-types'
import { SOURCE_LABEL } from '../commandPalette'
import type { ClaudeFileMention } from '../claudeMentions'

export type PaletteItem = SlashCommand | ClaudeFileMention

export function CommandPalette({ items, index, loading, onPick, onHover, currentStyle, mentions, searchFailed }: {
  currentStyle?: string; items: PaletteItem[]; index: number; loading: boolean; onPick: (c: PaletteItem) => void; onHover: (i: number) => void
  mentions?: boolean; searchFailed?: boolean
}) {
  const list = useRef<HTMLUListElement>(null)
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' }) }, [index])
  return <div className="command-palette fade-in">
    <ul ref={list} id="command-palette-list" role="listbox" aria-label={currentStyle !== undefined ? "Select an output style" : mentions ? "멘션 후보" : "명령"}>
      {currentStyle !== undefined && <li className="command-empty muted" role="presentation">Select an output style</li>}
      {items.map((c, i) => <li key={`${'path' in c ? c.path : c.source + ':' + c.name}-${i}`} id={`command-${i}`} data-index={i} role="option" aria-selected={currentStyle !== undefined ? c.name === currentStyle : i === index}
        className={i === index ? 'on' : ''} onMouseEnter={() => onHover(i)} onMouseDown={e => { e.preventDefault(); onPick(c) }}>
        {'path' in c ? <>
          <span className="command-name">{c.name}{c.type === 'directory' && '/'}</span>
          <span className="command-source">{c.type === 'directory' ? '폴더' : '파일'}</span>
          <span className="command-desc" title={c.path}>{c.path}</span>
        </> : <>
        <span className="command-name">{currentStyle !== undefined ? c.name : c.name === 'output-style' ? c.title : `${c.source === 'claude-agent' ? '@' : c.source === 'codex-skill' ? '$' : '/'}${c.name}`} {c.argumentHint && ` ${c.argumentHint}`}</span>
        <span className="command-source">{currentStyle !== undefined ? c.name === currentStyle ? '✓' : '' : SOURCE_LABEL[c.source]}</span>
        {c.description && <span className="command-desc" title={c.description}>{c.title && c.name !== 'output-style' ? `${c.title} · ` : ''}{c.description}</span>}
        </>}
      </li>)}
      {!items.length && <li className="muted command-empty">{mentions
        ? loading ? '파일을 찾는 중…' : searchFailed ? '파일을 검색하지 못했습니다. Esc로 닫을 수 있습니다.' : '맞는 파일·폴더나 에이전트가 없습니다'
        : loading ? '명령 목록을 읽는 중…' : '맞는 명령이 없습니다'}</li>}
    </ul>
  </div>
}
