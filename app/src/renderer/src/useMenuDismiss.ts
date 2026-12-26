import { useEffect } from 'react'
import { bindMenuDismiss } from './menuDismiss'

export function useMenuDismiss(open: boolean, close: () => void, selector = '.tree-menu'): void {
  useEffect(() => {
    if (open) return bindMenuDismiss(window, event => event.target instanceof Element && !!event.target.closest(selector), close)
  }, [open, selector])
}
