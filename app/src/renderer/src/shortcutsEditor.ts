// 편집기에서 이어 누르는 단축키. Monaco가 Ctrl+K를 자체 조합 키로 처리하므로 Monaco에 등록한다.
import { useEffect } from 'react'
import { keyOf, SHORTCUT_IDS } from '@shared/shortcuts'
import { monaco } from './monaco-setup'
import { runShortcut, useShortcutKeys } from './shortcuts'

function monacoKey(stroke: string): number | undefined {
  const parts = stroke.split('+')
  const code = monaco.KeyCode[parts.pop() as keyof typeof monaco.KeyCode]
  if (code === undefined) return
  const mod = { Ctrl: monaco.KeyMod.CtrlCmd, Alt: monaco.KeyMod.Alt, Shift: monaco.KeyMod.Shift } as Record<string, number>
  return parts.reduce((key, part) => key | mod[part], code as number)
}

export function useEditorChords(): void {
  const keys = useShortcutKeys()
  useEffect(() => {
    const added = SHORTCUT_IDS.flatMap(id => {
      const [first, second] = (keyOf(id, keys)?.split(' ') ?? []).map(monacoKey)
      if (!first || !second) return []
      const command = `hanul.${id}`
      return [
        monaco.editor.addCommand({ id: command, run: () => { if (!document.querySelector('[aria-modal="true"]')) runShortcut(id, document.activeElement) } }),
        monaco.editor.addKeybindingRule({ keybinding: monaco.KeyMod.chord(first, second), command, when: 'editorTextFocus' })
      ]
    })
    return () => added.forEach(each => each.dispose())
  }, [keys])
}
