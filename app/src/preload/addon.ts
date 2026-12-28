// 애드온 화면 전용 preload: window.hanul만 준다. 누가 불렀는지와 허용 여부는 본체가 정한다.
import { contextBridge, ipcRenderer } from 'electron'
import { ADDON_CALL_CHANNEL } from '../shared/channels'

type Result = { ok: true; data: unknown } | { ok: false; error: string }
const call = async (method: string, ...args: unknown[]): Promise<unknown> => {
  const result = await ipcRenderer.invoke(ADDON_CALL_CHANNEL, method, args) as Result
  if (!result.ok) throw new Error(result.error)
  return result.data
}

contextBridge.exposeInMainWorld('hanul', {
  insertText: (text: string) => call('insertText', text),
  sendToAI: (text: string) => call('sendToAI', text),
  copy: (text: string) => call('copy', text),
  saveFile: (name: string, data: string | Uint8Array) => call('saveFile', name, data),
  openLink: (url: string) => call('openLink', url),
  callTool: (server: string, tool: string, args?: unknown) => call('callTool', server, tool, args),
  runScript: (file: string, input?: unknown) => call('runScript', file, input),
  storage: {
    get: (key: string) => call('storageGet', key),
    set: (key: string, value: unknown) => call('storageSet', key, value)
  }
})
