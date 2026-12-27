import { t } from '../../shared/i18n'
// 한울 팀 도구(MCP) 연결 옵션. 대화 AI(파이프)와 CLI 화면(터미널)이 같이 쓴다.
// Claude: --mcp-config 로 주면 Claude가 PC의 모든 MCP 서버 연결을 기다려(느린 서버는 30초) 첫 답이 늦어진다.
// 그래서 한울 도구만 든 임시 플러그인 폴더를 만들어 --plugin-dir 로 준다(다른 서버는 기다리지 않음).
import { createHash } from 'node:crypto'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import type { McpServerConfig } from './types'
import { log } from '../log'

const DIR = 'mcp-plugins'

function claudeServers(servers: McpServerConfig[]) {
  return { mcpServers: Object.fromEntries(servers.map(({ name, ...config }) => [name, 'url' in config ? { type: 'http', ...config } : config])) }
}

/** 한울 도구만 든 플러그인 폴더(내용이 같으면 같은 폴더). base 아래 mcp-plugins/<해시> */
export function claudePluginDir(servers: McpServerConfig[], base: string): string {
  const json = JSON.stringify(claudeServers(servers))
  const dir = path.join(base, DIR, createHash('sha1').update(json).digest('hex').slice(0, 16))
  mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true })
  writeFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'hanul', version: '0.1.0', description: t('ai:teamTools') }))
  writeFileSync(path.join(dir, '.mcp.json'), json)
  return dir
}

export function claudeMcpArgs(servers: McpServerConfig[] | undefined, base: string): string[] {
  return servers?.length ? ['--plugin-dir', claudePluginDir(servers, base)] : []
}

export function codexMcpArgs(servers: McpServerConfig[] | undefined): string[] {
  return (servers ?? []).flatMap(({ name, ...config }) => ['-c', `mcp_servers.${name}=${JSON.stringify(config).replace(/"([^"\\]+)":/g, '"$1"=')}`])
}

/** 앱 시작 때 지난 실행의 임시 플러그인 폴더를 지운다(주소 번호가 실행마다 바뀐다) */
export function clearPluginDirs(base: string): void {
  // rmSync(recursive)는 한글 경로에서 Node가 비정상 종료된다(재현함) → 먼저 이름을 바꿔 치우고 비동기로 지운다(새 폴더와 겹치지 않게)
  const started = Date.now(), trash = path.join(base, `${DIR}-old-${started}`)
  try { renameSync(path.join(base, DIR), trash) }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('adapter', `mcp plugin dirs: ${String(e)}`); return }
  void rm(trash, { recursive: true, force: true })
    .then(() => log.info('adapter', `mcp plugin dirs cleared duration=${Date.now() - started}ms`))
    .catch(e => log.warn('adapter', `mcp plugin dirs: ${String(e)}`))
}
