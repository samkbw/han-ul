// Windows 알림 기록: 배너는 띄우지 않고 알림 센터에만 남긴다(공식 WinRT ToastNotification.SuppressPopup).
// Electron 알림에는 이 옵션이 없어 Windows PowerShell(5.1, WinRT 형식을 읽을 수 있음)로 보낸다.
import { spawn } from 'node:child_process'
import { app } from 'electron'
import { errMsg, log } from '../log'

type Entry = { title: string; body: string }
const queue: Entry[] = []
let running = false

const xml = (text: string) => text.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!)
const quote = (text: string) => `'${text.replace(/'/g, "''")}'`

function script({ title, body }: Entry): string {
  const appId = app.isPackaged ? 'com.han-ul.desktop' : 'com.han-ul.desktop.dev'
  const toast = `<toast><visual><binding template="ToastGeneric"><text>${xml(title)}</text><text>${xml(body)}</text></binding></visual></toast>`
  return [
    '$ErrorActionPreference = "Stop"',
    '$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]',
    '$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime]',
    '$x = New-Object Windows.Data.Xml.Dom.XmlDocument',
    `$x.LoadXml(${quote(toast)})`,
    '$t = [Windows.UI.Notifications.ToastNotification]::new($x)',
    '$t.SuppressPopup = $true',
    `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(${quote(appId)}).Show($t)`
  ].join('\n')
}

function next(): void {
  const entry = queue.shift()
  if (!entry) { running = false; return }
  running = true
  const started = Date.now()
  log.info('notify', `Windows 기록 시작 "${entry.title}"`)
  const encoded = Buffer.from(script(entry), 'utf16le').toString('base64')
  let stderr = ''
  try {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true })
    child.stderr.on('data', d => { stderr += String(d) })
    child.on('error', e => { log.error('notify', `Windows 기록 오류: ${errMsg(e)}`); next() })
    child.on('close', code => {
      if (code === 0) log.info('notify', `Windows 기록 완료 ${Date.now() - started}ms`)
      else log.error('notify', `Windows 기록 실패 code=${code} ${Date.now() - started}ms ${stderr.trim().slice(0, 300)}`)
      next()
    })
  } catch (e) { log.error('notify', `Windows 기록 오류: ${errMsg(e)}`); next() }
}

/** 알림 센터에만 남긴다(배너 없음). 차례로 처리한다 */
export function recordWindowsNotice(title: string, body: string): void {
  if (process.platform !== 'win32') return
  queue.push({ title, body })
  if (!running) next()
}
