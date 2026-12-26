const { app, ipcMain, BrowserWindow } = require('electron')
const { join, resolve } = require('node:path')
const { mkdirSync, writeFileSync } = require('node:fs')
const root = resolve(process.env.HANUL_SHOT_DATA)
app.setPath('appData', root)
require('../out/main/index.js')
app.whenReady().then(() => {
  const Database = require('better-sqlite3')
  const db = new Database(join(root, 'han-ul', 'han-ul.db'))
  const cwd = join(root, 'project'), home = join(root, 'account')
  mkdirSync(cwd, { recursive: true }); mkdirSync(home, { recursive: true })
  writeFileSync(join(cwd, 'hello.txt'), '파일 링크가 편집기로 열렸습니다.\n')
  writeFileSync(join(home, 'config.toml'), '# 화면 시험용 설정\napproval_policy = "on-request"\nsandbox_mode = "workspace-write"\n')
  const account = { id: 'shot-account', provider: 'codex', name: 'Codex 기본 계정', home, workerModel: 'default' }
  db.prepare('INSERT INTO accounts(id,provider,name,home) VALUES(?,?,?,?)').run(account.id, account.provider, account.name, home)
  db.prepare('INSERT INTO projects(id,name,path,created_at,last_opened_at) VALUES(?,?,?,?,?)').run('shot-project', '화면 시험', cwd, 1, 1)
  db.prepare('INSERT INTO conversations(id,project_id,title,lead_account_id,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('shot-conversation', 'shot-project', 'UI 확인', account.id, 1, 1)
  db.prepare('INSERT INTO messages(id,conversation_id,role,account_id,text,created_at) VALUES(?,?,?,?,?,?)').run('shot-message', 'shot-conversation', 'lead', account.id,
    `**완료했습니다.**\n\n- [hello.txt](<${join(cwd, 'hello.txt')}>) 파일을 확인하세요.\n- [웹 문서](https://example.com)\n\n\
\`\`\`powershell\nGet-Content C:\\project\\hello.txt\n\`\`\`\n\n<script>window.__unsafe = true</script>`, 1)
  db.prepare('UPDATE rules SET asked=1 WHERE id=1').run()
  db.close()
  ipcMain.removeHandler('accounts.list')
  ipcMain.handle('accounts.list', () => ({ ok: true, data: [{ account, installed: true, login: 'ok' }] }))
  ipcMain.removeHandler('accounts.models')
  ipcMain.handle('accounts.models', () => ({ ok: true, data: ['default'] }))
  ipcMain.removeHandler('ai.models')
  ipcMain.handle('ai.models', () => ({ ok: true, data: { models: ['default'] } }))
  ipcMain.handle('shots.mode', (_event, mode) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (mode === 'permission') win.webContents.send('permission.event', {
      id: 'shot-permission', provider: 'codex', accountId: account.id, accountName: account.name, sessionId: 'shot-session',
      kind: 'command', tool: 'item/commandExecution/requestApproval', detail: 'Get-Content C:\\project\\hello.txt', raw: { command: 'Get-Content C:\\project\\hello.txt', cwd }, canAlwaysAllow: true
    })
    if (mode === 'dismiss') win.webContents.send('permission.event', null)
    if (mode === 'progress') win.webContents.send('chat.event', { conversationId: 'shot-conversation', version: 1, event: { t: 'tool', phase: 'start', name: 'Get-Content C:\\project\\very-long-path\\'.repeat(20) } })
    return { ok: true, data: true }
  })
})
