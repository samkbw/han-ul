import { useEffect, useRef } from 'react'
import { t } from '../../../shared/i18n'
import { api, errText } from '../api'
import type { useFileModels } from './fileModels'

export function useClosePreparation(
  files: ReturnType<typeof useFileModels>, closing: { current: symbol | null },
  confirm: (ids: string[], current: () => boolean) => Promise<Map<string, number> | undefined>,
  onError: (msg: string) => void
) {
  const latest = useRef({ files, confirm, onError })
  latest.current = { files, confirm, onError }
  useEffect(() => {
    let prepared = false
    const resume = () => { prepared = document.body.inert = false }
    const prepare = async (ask: boolean, session = false) => {
      const { files, confirm, onError } = latest.current
      if (prepared) return true
      if (!session && (closing.current || files.pendingClose)) return false
      const transaction = Symbol()
      if (!session) closing.current = transaction
      const current = () => closing.current === transaction
      const models = files.models.current
      try {
        if (!session) document.body.inert = true
        const saves = [...models.values()].flatMap(m => m.saving ?? [])
        if ((await Promise.all(saves)).includes(false)) return false
        if (ask) {
          document.body.inert = false
          const discarded = await confirm([...models.keys()], current)
          if (!discarded || !current()) return false
          document.body.inert = true
          if ([...models.keys()].some(id => files.dirtyVersion(id) !== discarded.get(id))) return false
          await files.discardModels([...discarded.keys()])
        }
        await Promise.all([...models.values()].map(m => m.tracker.flush()))
        prepared = !session
        return true
      } catch (error) {
        onError(t('workspace:saveFailed', { error: errText(error) }))
        return false
      } finally {
        if (current()) closing.current = null
        if (!prepared && !session) resume()
      }
    }
    const off = api.onPrepare(async (mode, token) => {
      if (mode === 'resume') return resume()
      const ok = await prepare(mode === 'ask', mode === 'session')
      if (token) await api.invoke('copy.reply', token, ok)
    })
    const unload = (event: BeforeUnloadEvent) => {
      if (prepared || ![...latest.current.files.models.current.values()].some(m => m.saving || m.tracker.pending || !m.clean)) return
      event.preventDefault()
      event.returnValue = false
    }
    window.addEventListener('beforeunload', unload)
    let sent = ''
    const publish = () => {
      const all = [...latest.current.files.models.current.values()]
      const state = [all.some(m => !m.clean), all.some(m => !!m.saving || m.tracker.pending)] as const
      if (sent === state.join()) return
      sent = state.join()
      void api.invoke('copy.state', ...state)
    }
    void api.invoke('copy.ready')
    files.stateChanged.current = publish
    publish()
    return () => { files.stateChanged.current = () => {}; off(); window.removeEventListener('beforeunload', unload) }
  }, [closing])
}
