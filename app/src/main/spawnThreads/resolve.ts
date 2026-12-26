import path from 'node:path'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { hiddenConsoleBootstrap } from '../adapters/console'

/**
 * Windows: PATH 또는 npm 패키지의 실제 프로그램을 찾고, 없으면 JS 파일을 Electron의 Node로 띄운다.
 * Electron 대체 경로의 hidden=true(파이프 실행)에서만 숨은 콘솔에 붙는 준비 코드를 넣는다.
 */
export function resolveCli(bin: string, args: string[], env: NodeJS.ProcessEnv, hidden = true): { executable: string; args: string[]; env: NodeJS.ProcessEnv } {
  let executable = bin
  let launchArgs = args
  if (process.platform === 'win32') {
    for (const directory of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
      const exe = path.join(directory, `${bin}.exe`)
      if (existsSync(exe)) { executable = exe; break }
      const shim = path.join(directory, `${bin}.cmd`)
      if (!existsSync(shim)) continue
      const entry = readFileSync(shim, 'utf8').match(/"%(?:~dp0|dp0%)[\\/]([^"\r\n]+\.(?:c?js|mjs))"/i)
      if (!entry) throw new Error(`Unsupported CLI shim: ${shim}`)
      // 파이프·터미널 모두 패키지 안의 실제 프로그램을 우선 실행한다.
      const native = nativeBinary(path.resolve(directory, entry[1]), bin)
      if (native) { executable = native.exe; env = { ...env, CODEX_MANAGED_PACKAGE_ROOT: native.root, CODEX_MANAGED_BY_NPM: '1' }; break }
      executable = process.execPath
      launchArgs = hidden
        ? ['-e', `${hiddenConsoleBootstrap()}\nimport(require('node:url').pathToFileURL(process.argv[1]).href).catch(error => { console.error(error); process.exitCode = 1 });`, path.resolve(directory, entry[1]), ...args]
        : [path.resolve(directory, entry[1]), ...args]
      env = { ...env, ELECTRON_RUN_AS_NODE: '1' }
      break
    }
  }
  return { executable, args: launchArgs, env }
}

/** npm 패키지(…/<pkg>/bin/x.js)가 함께 내려받은 실제 프로그램: vendor/<플랫폼>/bin/<bin>.exe (선택 의존 패키지 안 포함) */
export function nativeBinary(entry: string, bin: string): { exe: string; root: string } | undefined {
  const root = path.dirname(path.dirname(entry))
  const vendors = [path.join(root, 'vendor')]
  try {
    const scoped = path.join(root, 'node_modules')
    for (const scope of readdirSync(scoped)) {
      const dir = path.join(scoped, scope)
      for (const name of scope.startsWith('@') ? readdirSync(dir) : ['']) vendors.push(path.join(dir, name, 'vendor'))
    }
  } catch { /* 선택 의존 패키지 없음 */ }
  for (const vendor of vendors) {
    let platforms: string[] = []
    try { platforms = readdirSync(vendor) } catch { continue }
    for (const platform of platforms) {
      const exe = path.join(vendor, platform, 'bin', `${bin}.exe`)
      if (existsSync(exe)) return { exe, root }
    }
  }
  return undefined
}

