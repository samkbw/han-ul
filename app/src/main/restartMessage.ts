import { readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { errMsg, log } from './log'

export interface RestartMessage { conversationId: string; text: string }
const MAX_AGE = 10 * 60_000

/** 설치 스크립트가 남긴, 다시 켠 뒤 대화에 한 번 보낼 말(폰 리모트는 대화가 시작돼야 이어진다). 읽으면 바로 지운다. */
export function takeRestartMessage(userData: string, now = Date.now()): RestartMessage | undefined {
  const file = join(userData, 'restart-message.json')
  try {
    const age = now - statSync(file).mtimeMs
    const content = readFileSync(file, 'utf8')
    rmSync(file)
    if (age > MAX_AGE) { log.info('restart', `message ignored: ${Math.round(age / 1000)}s old`); return }
    const { conversationId, text } = JSON.parse(content.replace(/^\uFEFF/, ''))
    if (typeof conversationId !== 'string' || !conversationId || typeof text !== 'string' || !text.trim()) throw new Error('invalid content')
    log.info('restart', `message waiting for ${conversationId}`)
    return { conversationId, text }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('restart', `message: ${errMsg(e)}`)
  }
}
