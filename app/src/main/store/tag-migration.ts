import { t } from '../../shared/i18n'
import { spawnSync } from 'node:child_process'
import { log, logOpSync } from '../log'
import { existingSdk } from '../sdk/location'

export interface LegacyLead { home: string; sessionId: string; cwd: string }
/** Returns the leads that could not be tagged (void = all handled). Failed leads stay in pending_tags for the normal retry. */
export type TagExisting = (leads: LegacyLead[]) => LegacyLead[] | void
export type RunTagProcess = (home: string, rows: LegacyLead[]) => { error?: Error; status: number | null; stdout: string; stderr: string }

const runOfficial: RunTagProcess = (home, rows) => {
  const sdk = existingSdk()
  if (!sdk) throw new Error(t('main:sdkPending'))
  const code = `
      import { readFileSync } from 'node:fs';
      const sdk = await import(process.argv[1]);
      let tagged = 0, missing = 0; const failed = [];
      for (const row of JSON.parse(readFileSync(0, 'utf8'))) {
        try { await sdk.tagSession(row.sessionId, 'hanul', { dir: row.cwd }); tagged++; }
        catch (error) { if (/not found/i.test(String(error))) missing++; else failed.push({ sessionId: row.sessionId, error: String(error) }); }
      }
      process.stdout.write(JSON.stringify({ tagged, missing, failed }));`
  return spawnSync(process.execPath, ['--input-type=module', '-e', code, sdk], {
    input: JSON.stringify(rows), encoding: 'utf8', windowsHide: true, timeout: 30000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLAUDE_CONFIG_DIR: home }
  })
}

/** openDb is synchronous: run the official asynchronous SDK in an isolated process per account. Never throws: failures are logged and returned. */
export function makeTagExisting(run: RunTagProcess = runOfficial): TagExisting {
  return leads => {
    const groups = new Map<string, LegacyLead[]>()
    for (const lead of leads) groups.set(lead.home, [...groups.get(lead.home) ?? [], lead])
    const failed: LegacyLead[] = []
    for (const [home, rows] of groups) logOpSync('migrate', `tag ${rows.length} existing Claude leads`, () => {
      let result: ReturnType<RunTagProcess>
      try { result = run(home, rows) } catch (error) { result = { error: error as Error, status: null, stdout: '', stderr: '' } }
      if (result.error || result.status !== 0) {
        failed.push(...rows)
        log.warn('migrate', `tagging failed for account ${home}: ${rows.length} leads left for retry (${result.error ?? result.stderr?.trim()})`)
        return
      }
      let parsed: { tagged: number; missing: number; failed?: { sessionId: string; error: string }[] }
      try { parsed = JSON.parse(result.stdout.trim()) } catch {
        failed.push(...rows)
        log.warn('migrate', `tagging output unreadable for account ${home}: ${rows.length} leads left for retry`)
        return
      }
      const bad = new Set((parsed.failed ?? []).map(f => f.sessionId))
      failed.push(...rows.filter(r => bad.has(r.sessionId)))
      if (bad.size) log.warn('migrate', `account ${home}: ${bad.size} leads failed to tag, left for retry (${parsed.failed!.map(f => `${f.sessionId}: ${f.error}`).join('; ')})`)
      log.info('migrate', `existing Claude tags ${home}: tagged ${parsed.tagged}, missing ${parsed.missing}, failed ${bad.size}`)
    })
    return failed
  }
}
export const tagExistingOfficial: TagExisting = makeTagExisting()
