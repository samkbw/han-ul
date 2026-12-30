import { useCallback, useEffect, useState } from 'react'
import type { WindowState } from '@shared/ipc-types'
import { api } from './api'

// 창 상태(이 창의 화면·고정·실행할 때 열 창 등)는 본체가 저장한다. 다른 창(설정 창)에서 바꿔도 본체가 알려 같이 바뀐다.
let current: WindowState = { mode: 'basic', pinned: false, openOnLaunch: 'main', launchAtLogin: true, loginShowMini: false, closeAction: 'tray' }
let ready = false // 저장된 상태를 읽기 전에는 창별 준비(작업 폴더 만들기 등)를 하지 않는다
let loading: Promise<void> | undefined
let saving = Promise.resolve()
const EVENT = 'hanul.windowState'
const publish = (state: WindowState) => {
  current = state
  window.dispatchEvent(new CustomEvent(EVENT, { detail: state }))
}
const load = (): Promise<void> => loading ??= (async () => {
  const started = performance.now()
  const state = await api.invoke('window.state')
  ready = true
  publish(state)
  console.info(`[화면] 창 상태 읽기 완료 ${state.mode} ${Math.round(performance.now() - started)}ms`)
})()

/** 순서대로 저장한다. 실패는 로그에 남기고 부른 쪽에도 알려 화면에 보이게 한다(다음 저장은 이어서 한다). */
const queue = (label: string, work: () => Promise<WindowState>): Promise<void> => {
  const run = saving.then(async () => {
    await load()
    const started = performance.now()
    publish(await work())
    console.info(`[화면] ${label} 완료 ${Math.round(performance.now() - started)}ms`)
  })
  saving = run.catch(e => console.error(`[화면] ${label} 실패`, e))
  return run
}

/** 미니 창·본창 열기(부른 창은 그대로) */
export function showWindow(target: 'main' | 'mini' | 'settings', via: string): Promise<void> {
  const started = performance.now()
  const channel = target === 'main' ? 'window.openMain' : target === 'mini' ? 'window.openMini' : 'window.openSettings'
  console.info(`[창] ${target} 열기 시작 (${via})`)
  return api.invoke(channel).then(() => console.info(`[창] ${target} 열기 완료 ${Math.round(performance.now() - started)}ms`))
    .catch(e => console.error(`[창] ${target} 열기 오류 ${Math.round(performance.now() - started)}ms`, e))
}

export function useWindowState() {
  const [state, setState] = useState<WindowState>(current)
  useEffect(() => {
    const onChange = (e: Event) => setState((e as CustomEvent<WindowState>).detail)
    window.addEventListener(EVENT, onChange)
    // 다른 창(설정 창)에서 창 설정을 바꾸면 본체가 알려 준다
    const off = api.onWindowState(state => { console.info('[화면] 본체 창 상태 받음'); if (ready) publish(state) })
    setState(current)
    void load().catch(e => console.error('[화면] 창 상태 읽기 실패', e))
    return () => { window.removeEventListener(EVENT, onChange); off() }
  }, [])
  const setPinned = useCallback((pinned: boolean) => queue('고정 전환', () => api.invoke('window.setPinned', pinned)), [])
  const setOpenOnLaunch = useCallback((role: WindowState['openOnLaunch']) => queue('실행할 때 열 창 저장', () => api.invoke('window.setOpenOnLaunch', role)), [])
  const setLaunchAtLogin = useCallback((v: boolean) => queue('시작 시 실행 저장', () => api.invoke('window.setLaunchAtLogin', v)), [])
  const setLoginShowMini = useCallback((v: boolean) => queue('자동 실행 때 미니 창 저장', () => api.invoke('window.setLoginShowMini', v)), [])
  const setCloseAction = useCallback((a: WindowState['closeAction']) => queue('닫기 동작 저장', () => api.invoke('window.setCloseAction', a)), [])
  return { ...state, ready, setPinned, setOpenOnLaunch, setLaunchAtLogin, setLoginShowMini, setCloseAction }
}
