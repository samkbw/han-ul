// 터미널 한 개 화면(xterm.js). 키 입력·한글 입력(IME)은 xterm이 받아 본체 터미널로 보내고, 크기는 칸에 맞춘다.
import { t as translate } from '../../../shared/i18n'
import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { api } from '../api'
import { attachTerminal } from '../terminalBus'
import { currentTheme, onThemeChange } from '../theme'
import { isDarkTheme, type ThemeName } from '@shared/ipc-types'
import { currentCodeFont, onCodeFontChange } from '../settings/codeFont'

/** 지금 테마의 화면색(--bg). 테마 바뀜 알림은 data-theme을 바꾼 뒤에 와서 새 값을 읽는다. */
const pageBackground = () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()

// 고대비는 VS Code High Contrast 터미널 색(검정/흰 바탕, 밝은 커서·선택)
const xtermColors = (theme: ThemeName) => theme === 'hcDark'
  ? { background: '#000000', foreground: '#ffffff', cursor: '#ffffff', selectionBackground: '#ffffff', selectionForeground: '#000000' }
  : theme === 'hcLight'
    ? { background: '#ffffff', foreground: '#000000', cursor: '#0f4a85', selectionBackground: '#0f4a85', selectionForeground: '#ffffff' }
    : isDarkTheme(theme)
      ? { background: pageBackground(), foreground: '#e6e6e6', cursor: '#e6e6e6', selectionBackground: '#3a4552' }
      : { background: pageBackground(), foreground: '#1f1f1f', cursor: '#24406e', selectionBackground: '#c9d6ee' }

export function XtermView({ terminalId, visible, onExit, focusKey }: { terminalId: string; visible: boolean; onExit?: (code: number, stopped?: true) => void; focusKey?: unknown }) {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<{ t: Terminal; fit: FitAddon } | null>(null)
  const exitRef = useRef(onExit)
  exitRef.current = onExit
  useEffect(() => {
    if (!host.current) return
    const theme = currentTheme() // Windows 밝기가 아니라 한울 테마를 따른다
    const font = currentCodeFont()
    const t = new Terminal({
      fontFamily: font.family, fontSize: font.size, cursorBlink: true, scrollback: 5000,
      allowProposedApi: true, theme: xtermColors(theme)
    })
    const fit = new FitAddon()
    t.loadAddon(fit)
    t.loadAddon(new WebLinksAddon((_e, url) => { void api.invoke('links.openWeb', url).catch(err => console.error('[터미널] 링크 열기 오류', err)) }))
    t.open(host.current)
    term.current = { t, fit }
    const input = t.onData(data => { void api.invoke('terminal.write', terminalId, data).catch(() => undefined) })
    // Shift+Enter = 줄바꿈: Claude Code 공식 /terminal-setup이 VS Code 터미널에 넣는 값과 같은 ESC+CR을 보낸다
    t.attachCustomKeyEventHandler(e => {
      if (e.type === 'keydown' && e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault() // 브라우저가 후속 keypress를 만들어 일반 Enter를 보내는 것을 막는다.
        void api.invoke('terminal.write', terminalId, '\u001b\r').catch(() => undefined)
        return false
      }
      return true
    })
    const detach = attachTerminal(terminalId, data => t.write(data), e => {
      if (e.data) t.write(e.data)
      if (e.exit !== undefined) {
        t.write(`\r\n\x1b[2m[${e.stopped ? translate('workspace:stopped') : translate('workspace:exitCode', { code: e.exit })}]\x1b[0m\r\n`)
        exitRef.current?.(e.exit, e.stopped)
      }
    })
    let last = ''
    const resize = () => {
      if (!host.current || host.current.clientWidth < 20 || host.current.clientHeight < 20) return
      try { fit.fit() } catch { return }
      const key = `${t.cols}x${t.rows}`
      if (key === last) return
      last = key
      void api.invoke('terminal.resize', terminalId, t.cols, t.rows).catch(() => undefined)
    }
    const observer = new ResizeObserver(() => resize())
    observer.observe(host.current)
    resize()
    console.info(`[터미널] 화면 붙음 ${terminalId}`)
    const offTheme = onThemeChange(next => { t.options.theme = xtermColors(next); console.debug(`[터미널] 테마 반영 ${next} ${terminalId}`) })
    const offFont = onCodeFontChange(next => {
      t.options.fontFamily = next.family
      t.options.fontSize = next.size
      fit.fit()
      console.debug(`[터미널] 글꼴 반영 ${next.size}px ${terminalId}`)
    })
    return () => { offTheme(); offFont(); observer.disconnect(); input.dispose(); detach(); t.dispose(); term.current = null }
  }, [terminalId])
  useEffect(() => {
    if (!visible || !term.current) return
    const { t, fit } = term.current
    requestAnimationFrame(() => { try { fit.fit() } catch { /* hidden */ } t.focus() })
  }, [visible, focusKey])
  return <div className="xterm-host" ref={host} style={{ display: visible ? undefined : 'none' }} data-terminal-id={terminalId} />
}
