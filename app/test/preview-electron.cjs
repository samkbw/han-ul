// Run with the installed Electron executable: electron test/preview-electron.cjs
require('tsx/cjs')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { mkdtemp, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const { BrowserTabs } = require('../src/main/browser/index.ts')
app.on('window-all-closed', () => {})

async function run() {
  const root = await mkdtemp(path.join(tmpdir(), 'hanul-preview-electron-'))
  const browser = new BrowserTabs(() => win, () => ({}))
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, webviewTag: true } })
  try {
    const host = win.webContents
    const mount = async file => {
      const url = await browser.local.open(host, root, file)
      const attached = once(host, 'did-attach-webview')
      await host.executeJavaScript(`(() => {
        document.body.replaceChildren()
        const view = document.createElement('webview')
        view.partition = 'hanul-preview'
        view.src = ${JSON.stringify(url)}
        document.body.append(view)
      })()`)
      const [, guest] = await attached
      await once(guest, 'did-finish-load')
      return { url, guest }
    }
    const html = '<link rel="stylesheet" href="style.css"><p>Preview</p>'
    await writeFile(path.join(root, 'page.html'), html)
    await writeFile(path.join(root, 'style.css'), 'p { color: rgb(12, 34, 56) }')
    await host.loadURL('data:text/html,' + encodeURIComponent(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'self'"><body></body>`
    ))
    const { url, guest } = await mount('page.html')
    const color = () => guest.executeJavaScript("getComputedStyle(document.querySelector('p')).color")
    assert.equal(await color(), 'rgb(12, 34, 56)')
    assert.equal(browser.local.affected(host, url, ['unrelated.css']), false)
    assert.equal(browser.local.affected(host, url, ['style.css']), true)
    await writeFile(path.join(root, 'style.css'), 'p { color: rgb(45, 67, 89) }')
    const refreshed = once(guest, 'did-finish-load')
    guest.reloadIgnoringCache()
    await refreshed
    assert.equal(await color(), 'rgb(45, 67, 89)')
    browser.local.close(host, url)
    assert.equal(browser.local.affected(host, url, ['page.html']), false)
    console.log('HTML preview and CSS refresh passed')

    await writeFile(path.join(root, 'image.png'), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZxoAAAAASUVORK5CYII=', 'base64'
    ))
    const image = await mount('image.png')
    assert.equal(await image.guest.executeJavaScript('document.images[0].naturalWidth'), 1)
    console.log('Image preview passed')
    browser.local.close(host, image.url)

    await writeFile(path.join(root, 'document.pdf'), '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n')
    const pdf = await mount('document.pdf')
    let viewerReady = false
    for (let i = 0; i < 50 && !viewerReady; i++) {
      viewerReady = pdf.guest.mainFrame.framesInSubtree.some(frame =>
        frame.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/'))
      if (!viewerReady) await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.equal(viewerReady, true, 'Chromium PDF viewer did not attach')
    console.log('HTML, CSS reload, PNG and PDF preview passed')
  } finally {
    win.destroy()
    await rm(root, { recursive: true, force: true })
  }
}

const timeout = setTimeout(() => { console.error('Electron preview timed out'); app.exit(1) }, 20_000)
app.whenReady().then(run).then(() => app.exit(0), error => {
  console.error(error)
  app.exit(1)
}).finally(() => clearTimeout(timeout))
