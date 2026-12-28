import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { command, type SpawnCli } from './process'
import type { Account } from './types'
import { log } from '../log'

// requestUserInput is part of the default app-server schema; the others need initialize capabilities.experimentalApi.
export const codexFeatureNames = ['item/tool/requestUserInput', 'collaborationMode', 'additionalContext', 'thread/prediction/request', 'thread/queue', 'thread/backgroundTerminals/list', 'turn/steer', 'turn/interrupt'] as const
export type FeatureName = typeof codexFeatureNames[number]
export const experimentalFeatures: readonly FeatureName[] = ['collaborationMode', 'additionalContext', 'thread/prediction/request', 'thread/queue', 'thread/backgroundTerminals/list']
export interface CodexFeatures {
  version: string
  enabled: Record<'item/tool/requestUserInput' | 'collaborationMode' | 'thread/prediction/request', boolean> & Partial<Record<FeatureName, boolean>>
  shapes: Record<string, any>
}
/** 공식 JSON-RPC 코드(없는 메서드). 설치된 Codex에 있는지는 공식 스키마로 먼저 정한다 */
export const noCodexFeatures = (): CodexFeatures => ({ version: '', enabled: { 'item/tool/requestUserInput': false, collaborationMode: false, additionalContext: false, 'thread/prediction/request': false, 'thread/queue': false, 'thread/backgroundTerminals/list': false, 'turn/steer': false, 'turn/interrupt': false }, shapes: {} })

export function inspectCodexSchema(server: any, turn: any, request: any, response: any, completed?: any, prediction?: { client?: any; notification?: any; backgroundResponse?: any }): CodexFeatures {
  const result = noCodexFeatures()
  const q = request?.definitions?.ToolRequestUserInputQuestion
  const answer = response?.definitions?.ToolRequestUserInputAnswer
  const branch = server?.oneOf?.find((b: any) => b.properties?.method?.enum?.includes('item/tool/requestUserInput'))
  result.enabled['item/tool/requestUserInput'] = !!branch && ['id', 'header', 'question'].every(k => q?.properties?.[k]?.type === 'string')
    && request?.properties?.questions?.type === 'array' && answer?.properties?.answers?.type === 'array' && answer.properties.answers.items?.type === 'string'
    && !!response?.properties?.answers?.additionalProperties
    && (response.required ?? []).every((k: string) => k === 'answers') && (answer.required ?? []).every((k: string) => k === 'answers')
  const defs = turn?.definitions
  const context = turn?.properties?.additionalContext
  const contextEntry = defs?.AdditionalContextEntry
  result.enabled.additionalContext = [context?.type].flat().includes('object')
    && context?.additionalProperties?.$ref === '#/definitions/AdditionalContextEntry'
    && contextEntry?.properties?.kind?.$ref === '#/definitions/AdditionalContextKind'
    && defs?.AdditionalContextKind?.enum?.includes('untrusted')
    && [contextEntry?.properties?.name?.type].flat().includes('string')
    && contextEntry?.properties?.value?.type === 'string'
    && (contextEntry.required ?? []).every((field: string) => ['kind', 'name', 'value'].includes(field))
  result.enabled.collaborationMode = !!turn?.properties?.collaborationMode && defs?.ModeKind?.enum?.includes('plan') && defs.ModeKind.enum.includes('default')
    && defs?.Settings?.properties?.model?.type === 'string' && (defs.Settings.required ?? []).every((k: string) => ['model', 'reasoning_effort', 'developer_instructions'].includes(k))
    && ['mode', 'settings'].every(k => !!defs?.CollaborationMode?.properties?.[k])
    && (defs.CollaborationMode.required ?? []).every((k: string) => ['mode', 'settings'].includes(k))
  // Composer predictions: experimental request + notification, as used by the official Codex extension.
  const client = prediction?.client, note = prediction?.notification
  const reqBranch = client?.oneOf?.find((b: any) => b.properties?.method?.enum?.includes('thread/prediction/request'))
  const reqParams = client?.definitions?.ThreadPredictionRequestParams
  const noteBranch = note?.oneOf?.find((b: any) => b.properties?.method?.enum?.includes('thread/prediction/updated'))
  const updated = note?.definitions?.ThreadPredictionUpdatedNotification
  const completedResult = note?.definitions?.ThreadPredictionResult?.oneOf?.find((b: any) => b.properties?.type?.enum?.includes('completed'))
  result.enabled['thread/prediction/request'] = !!reqBranch && !!noteBranch
    && ['threadId', 'sourceTurnId'].every(k => reqParams?.properties?.[k]?.type === 'string') && (reqParams.required ?? []).every((k: string) => ['threadId', 'sourceTurnId'].includes(k))
    && ['threadId', 'sourceTurnId'].every(k => updated?.properties?.[k]?.type === 'string') && !!updated?.properties?.result
    && [completedResult?.properties?.text?.type].flat().includes('string')
  const has = (method: string) => !!client?.oneOf?.find((b: any) => b.properties?.method?.enum?.includes(method))
  const params = (name: string, fields: Record<string, string>, allowed: string[] = Object.keys(fields)) => {
    const shape = client?.definitions?.[name]
    return !!shape && Object.entries(fields).every(([field, type]) => [shape.properties?.[field]?.type].flat().includes(type))
      && (shape.required ?? []).every((field: string) => allowed.includes(field))
  }
  const terminals = prediction?.backgroundResponse
  const data = terminals?.properties?.data
  const terminal = terminals?.definitions?.ThreadBackgroundTerminal
  const command = completed?.definitions?.ThreadItem?.oneOf?.find((item: any) => item.properties?.type?.enum?.includes('commandExecution'))
  result.enabled['thread/backgroundTerminals/list'] = [command?.properties?.processId?.type].flat().includes('string')
    && has('thread/backgroundTerminals/list')
    && params('ThreadBackgroundTerminalsListParams', { threadId: 'string', cursor: 'string' })
    && data?.type === 'array' && data.items?.$ref === '#/definitions/ThreadBackgroundTerminal'
    && ['processId', 'command'].every(field => terminal?.properties?.[field]?.type === 'string')
    && [terminals?.properties?.nextCursor?.type].flat().includes('string')
  result.enabled['thread/queue'] = ['add', 'list', 'update', 'delete', 'reorder', 'start'].every(name => has(`thread/queue/${name}`))
    && !!note?.oneOf?.find((b: any) => b.properties?.method?.enum?.includes('thread/queue/changed'))
    && params('ThreadQueueAddParams', { threadId: 'string', clientUserMessageId: 'string', input: 'array' })
    && params('ThreadQueueListParams', { threadId: 'string' })
    && params('ThreadQueueDeleteParams', { threadId: 'string', queuedSubmissionId: 'string' })
    && params('ThreadQueueStartParams', { threadId: 'string', queuedSubmissionId: 'string' })
  result.enabled['turn/steer'] = has('turn/steer') && params('TurnSteerParams', { threadId: 'string', expectedTurnId: 'string', input: 'array' }, ['threadId', 'expectedTurnId', 'input', 'clientUserMessageId'])
  result.enabled['turn/interrupt'] = has('turn/interrupt') && params('TurnInterruptParams', { threadId: 'string', turnId: 'string' })
  const remoteControl = ['remoteControl/enable', 'remoteControl/disable', 'remoteControl/status/read', 'remoteControl/pairing/start', 'remoteControl/pairing/status'].every(has)
    && params('RemoteControlEnableParams', { ephemeral: 'boolean' }) && params('RemoteControlDisableParams', { ephemeral: 'boolean' })
    && params('RemoteControlPairingStartParams', { manualCode: 'boolean' }) && params('RemoteControlPairingStatusParams', { pairingCode: 'string', manualPairingCode: 'string' })
    && !!note?.oneOf?.find((b: any) => b.properties?.method?.enum?.includes('remoteControl/status/changed'))
  const methods: string[] = (client?.oneOf ?? []).flatMap((b: any) => b.properties?.method?.enum ?? [])
  result.shapes = { ...(methods.length ? { methods } : {}), threadUnsubscribe: has('thread/unsubscribe'), remoteControl, request: request ?? null, response: response ?? null, collaborationMode: defs?.CollaborationMode ?? null, settings: defs?.Settings ?? null, modes: defs?.ModeKind?.enum ?? [], completedPlan: completed?.definitions?.ThreadItem?.oneOf?.find((b: any) => b.properties?.type?.enum?.includes('plan')) ?? null }
  return result
}

// Process lifetime cache: CLI updates are detected on the next app start.
const versions = new WeakMap<SpawnCli, Map<string, Promise<string>>>()
function codexVersion(spawn: SpawnCli, acc: Account): Promise<string> {
  let homes = versions.get(spawn)
  if (!homes) { homes = new Map(); versions.set(spawn, homes) }
  const key = path.resolve(acc.home)
  let work = homes.get(key)
  if (!work) { work = command(spawn, 'codex', ['--version'], acc); homes.set(key, work) }
  return work
}
const probes = new Map<string, Promise<CodexFeatures>>()
export async function detectCodexFeatures(spawn: SpawnCli, acc: Account, cacheFile?: string): Promise<CodexFeatures> {
  const started = Date.now()
  log.info('codex', 'feature probe start')
  let version = ''
  try { version = await codexVersion(spawn, acc) }
  catch (e) { log.warn('codex', `feature probe error duration=${Date.now() - started}ms: ${String(e)}`); return noCodexFeatures() }
  const key = `${cacheFile ?? ''}:${version}`
  let work = probes.get(key)
  if (!work) {
    work = (async () => {
      if (cacheFile) {
        try {
          const saved = JSON.parse(readFileSync(cacheFile, 'utf8'))
          if (saved.version === version && codexFeatureNames.every(n => typeof saved.enabled?.[n] === 'boolean') && typeof saved.shapes?.remoteControl === 'boolean' && Array.isArray(saved.shapes.methods)) return saved as CodexFeatures
        } catch { /* First run or unreadable cache: probe the installed CLI. */ }
      }
      const dir = mkdtempSync(path.join(tmpdir(), 'hanul-codex-schema-'))
      let result = noCodexFeatures()
      try {
        const stable = path.join(dir, 'default'), experimental = path.join(dir, 'experimental')
        await command(spawn, 'codex', ['app-server', 'generate-json-schema', '--out', stable], acc)
        await command(spawn, 'codex', ['app-server', 'generate-json-schema', '--experimental', '--out', experimental], acc)
        const read = (base: string, file: string) => { try { return JSON.parse(readFileSync(path.join(base, file), 'utf8')) } catch { return undefined } }
        result = inspectCodexSchema(read(stable, 'ServerRequest.json'), read(experimental, 'v2/TurnStartParams.json'), read(stable, 'ToolRequestUserInputParams.json'), read(stable, 'ToolRequestUserInputResponse.json'), read(experimental, 'v2/ItemCompletedNotification.json'),
          { client: read(experimental, 'ClientRequest.json'), notification: read(experimental, 'ServerNotification.json'), backgroundResponse: read(experimental, 'v2/ThreadBackgroundTerminalsListResponse.json') })
      } catch (e) { log.warn('codex', `feature probe error duration=${Date.now() - started}ms: ${String(e)}`) }
      finally { await rm(dir, { recursive: true, force: true }).catch(e => log.warn('codex', `temp dir remove: ${String(e)}`)) }
      result.version = version
      persistCodexFeatures(result, cacheFile)
      return result
    })()
    probes.set(key, work)
  }
  const result = await work
  log.info('codex', `feature probe complete version=${version} duration=${Date.now() - started}ms`)
  return result
}

export function persistCodexFeatures(features: CodexFeatures, cacheFile?: string): void {
  if (!cacheFile) return
  try { mkdirSync(path.dirname(cacheFile), { recursive: true }); writeFileSync(cacheFile, JSON.stringify(features), 'utf8') }
  catch (e) { log.warn('codex', `feature cache error: ${String(e)}`) }
}
