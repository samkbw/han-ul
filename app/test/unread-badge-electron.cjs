// Run with the installed Electron executable: electron test/unread-badge-electron.cjs
require('tsx/cjs')
const assert = require('node:assert/strict')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const { badgeImages } = require('../src/main/notify/badge.ts')
const { badgeScales } = require('../src/main/notify/badgeCanvas.ts')
app.on('window-all-closed', () => {})

async function run() {
  const icon = path.join(__dirname, '../build/icon.ico')
  for (const text of ['1', '9+']) {
    const images = await badgeImages(icon, text)
    for (const image of [images.tray, images.overlay]) {
      assert.deepEqual(image.getScaleFactors().sort((a, b) => a - b), [...badgeScales])
      for (const scale of badgeScales) {
        const png = image.toPNG({ scaleFactor: scale })
        assert.equal(png.readUInt32BE(16), 16 * scale)
        assert.equal(png.readUInt32BE(20), 16 * scale)
      }
    }
    for (const image of [images.tray, images.overlay]) {
      const bitmap = image.toBitmap({ scaleFactor: 2 })
      const colors = []
      for (let i = 0; i < bitmap.length; i += 4) colors.push([...bitmap.subarray(i, i + 4)])
      assert.ok(colors.some(([b, g, r, a]) => r > 200 && g < 60 && b < 60 && a === 255))
      assert.ok(colors.some(([b, g, r, a]) => r > 245 && g > 245 && b > 245 && a === 255))
      if (image === images.overlay) assert.ok(colors.some(([, , , a]) => a > 0 && a < 255))
      if (image === images.tray) {
        const red = ([b, g, r, a]) => r > 200 && g < 60 && b < 60 && a === 255
        assert.ok(red(colors[28 * 32 + 26]), 'tray badge must cover the lower right')
        assert.ok(!red(colors[2 * 32 + 2]), 'tray badge must leave the upper left visible')
      }
    }
    assert.equal(await badgeImages(icon, text), images)
  }
  assert.equal(BrowserWindow.getAllWindows().length, 0)
  console.log('Unread badge Canvas and DPI representations passed')
}

const timeout = setTimeout(() => { console.error('Badge rendering timed out'); app.exit(1) }, 20_000)
app.whenReady().then(run).then(() => app.exit(0), error => {
  console.error(error)
  app.exit(1)
}).finally(() => clearTimeout(timeout))
