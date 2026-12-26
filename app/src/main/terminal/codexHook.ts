// Codex command hook entry point (non-Windows). Forward only the event name, turn id and session id to the app.
async function forward(): Promise<void> {
  const url = process.env.HANUL_CODEX_HOOK_URL
  if (!url || !/^http:\/\/127\.0\.0\.1:\d+\/hook\/[\da-f-]+$/i.test(url)) return
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > 1024 * 1024) return
    chunks.push(chunk)
  }
  const { hook_event_name, turn_id, session_id } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (typeof hook_event_name !== 'string') return
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hook_event_name, ...(typeof turn_id === 'string' ? { turn_id } : {}), ...(typeof session_id === 'string' ? { session_id } : {}) }),
    redirect: 'error',
    signal: AbortSignal.timeout(2000)
  })
  await response.body?.cancel()
}

// A missing app or invalid payload must not change the Codex turn.
void forward().catch(() => undefined)
