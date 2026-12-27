import { t } from '../../shared/i18n'
// 한울 팀 도구 연결기(resources/hanul-mcp.cjs) 설정과 연결 파일.
// AI에게 주는 MCP 설정은 한울 실행 파일 + 연결기 경로 + 연결 파일 + 키뿐이라 실행마다 같다.
// 포트·토큰은 실행마다 바뀌므로 userData의 연결 파일에만 쓰고, 연결기가 시작할 때 읽는다.
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { McpServerConfig } from '../adapters/types'
import { log } from '../log'

export const CONNECTOR_FILE = 'hanul-mcp.cjs'
export const DISCOVERY_FILE = 'mcp-bridge.json'

/** 설치본은 asar 밖(resources), 개발 실행(out/main)·시험(src/main/bridge)은 app/resources */
export function connectorScript(): string {
  const resources = (process as { resourcesPath?: string }).resourcesPath
  const candidates = [
    ...(resources ? [path.join(resources, CONNECTOR_FILE)] : []),
    path.resolve(__dirname, '../../resources', CONNECTOR_FILE),
    path.resolve(__dirname, '../../../resources', CONNECTOR_FILE)
  ]
  const found = candidates.find(file => !file.includes('.asar' + path.sep) && existsSync(file))
  if (!found) throw new Error(t('ai:connectorMissing', { paths: candidates.join(', ') }))
  return found
}

export function connectorConfig(discoveryFile: string, key: string, script = connectorScript()): McpServerConfig {
  return { name: 'hanul', command: process.execPath, args: [script, discoveryFile, key], env: { ELECTRON_RUN_AS_NODE: '1' } }
}

/** 설정에서 연결 키를 꺼낸다(연결기 설정이면 마지막 인수, 예전 주소 설정이면 경로) */
export function connectorKey(config: McpServerConfig): string | undefined {
  if ('url' in config) return decodeURIComponent(new URL(config.url).pathname.slice(1))
  return config.args.at(-1)
}

/** 연결 파일을 통째로 바꿔 쓴다(읽는 쪽이 반쯤 쓴 파일을 보지 않게) */
export function writeDiscovery(file: string, value: { port: number; token: string; pid: number }): void {
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify({ ...value, startedAt: Date.now() }), { encoding: 'utf8', mode: 0o600 })
  renameSync(temp, file)
  log.info('bridge', `discovery written ${file} port=${value.port}`)
}

/** 내 토큰이 적힌 연결 파일만 지운다(다른 실행이 쓴 파일은 두기) */
export function removeDiscovery(file: string, token: string): void {
  try {
    if (JSON.parse(readFileSync(file, 'utf8')).token !== token) return
    unlinkSync(file)
    log.info('bridge', `discovery removed ${file}`)
  } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('bridge', `discovery remove: ${String(e)}`) }
}
