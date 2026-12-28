import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import type { Plugin } from 'vite'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

const { collectBundledPackages } = createRequire(resolve('package.json'))('./scripts/licenses.cjs')

function bundledLicenses(): Plugin {
  return {
    name: 'hanul-bundled-licenses',
    apply: 'build',
    generateBundle: {
      order: 'pre',
      handler(_, bundle) {
        const moduleIds = Object.values(bundle).flatMap(chunk => chunk.type === 'chunk' ? chunk.moduleIds : [])
        const packages = collectBundledPackages(moduleIds)
        const source = JSON.stringify(packages)
        const hash = createHash('sha256').update(source).digest('hex')
        this.emitFile({ type: 'asset', fileName: `bundled-licenses-${hash}.json`, source })
      }
    }
  }
}

export default defineConfig({
  main: {
    plugins: [bundledLicenses()],
    build: { emptyOutDir: false, externalizeDeps: true, rollupOptions: { external: /^@anthropic-ai\/claude-agent-sdk(?:$|[-/])/, input: { index: resolve('src/main/index.ts'), 'spawn-thread': resolve('src/main/spawnThreads/worker.ts'), 'session-reader': resolve('src/main/sessions/claude-reader.ts'), 'codex-hook': resolve('src/main/terminal/codexHook.ts'), 'project-watcher': resolve('src/main/projects/watcherProcess.ts') } } }
  },
  preload: {
    plugins: [bundledLicenses()],
    build: { isolatedEntries: true, emptyOutDir: false, externalizeDeps: true, rollupOptions: { input: { index: resolve('src/preload/index.ts'), notice: resolve('src/preload/notice.ts'), addon: resolve('src/preload/addon.ts') } } }
  },
  renderer: {
    resolve: { alias: { '@shared': resolve('src/shared') } },
    plugins: [react(), bundledLicenses()],
    worker: { plugins: () => [bundledLicenses()] },
    build: { emptyOutDir: false, rollupOptions: { input: { index: resolve('src/renderer/index.html'), notice: resolve('src/renderer/notice.html'), update: resolve('src/renderer/update.html'), 'schedule-detail': resolve('src/renderer/schedule-detail.html') } } }
  }
})
