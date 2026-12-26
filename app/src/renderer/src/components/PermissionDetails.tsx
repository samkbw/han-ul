import type { PermissionPopup } from '@shared/ipc-types'

function fields(value: unknown): [string, unknown][] {
  return value && typeof value === 'object' ? Object.entries(value) : []
}

function valueText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

function FileChanges({ value }: { value: unknown }) {
  return <>{fields(value).map(([key, change]) => {
    const entries = fields(change)
    return <section key={key}>
      {!Array.isArray(value) && <p>{key}</p>}
      {entries.length ? entries.map(([name, detail]) => <div key={name}><span>{name}</span><pre>{valueText(detail)}</pre></div>)
        : <pre>{valueText(change)}</pre>}
    </section>
  })}</>
}

const routingFields = new Set(['threadId', 'turnId', 'itemId', 'environmentId', 'approvalId', 'callId', 'conversationId'])

export function PermissionDetails({ request }: { request: PermissionPopup }) {
  const raw = request.raw as { input?: unknown; tool_name?: string } | null
  // 공식 대조(2026-12-15): VS Code Claude webview/index.js:37·644 — 승인 카드에 도구·입력·요청 이유를 표시한다(SDK 필드는 sdk.d.ts:5410).
  if (request.provider === 'claude') return <>
    {request.title && <h4>{request.title}</h4>}
    <p>{raw?.tool_name ?? request.tool}</p>
    {request.displayName && <p>{request.displayName}</p>}
    {request.description && <pre>{request.description}</pre>}
    {request.decisionReason && <pre>{request.decisionReason}</pre>}
    {request.blockedPath && <pre>{request.blockedPath}</pre>}
    {fields(raw?.input).map(([key, value]) => <div key={key}><span>{key}</span><pre>{valueText(value)}</pre></div>)}
  </>

  // 공식 대조(2026-12-15): Codex webview.asar 941648.f08989ca69.js:4·210371.ee4247913a.js:3 — 승인 이유·네트워크 대상·파일 변경을 표시한다.
  return <>
    <p>{request.tool}</p>
    {fields(raw).filter(([key, value]) => value != null && !routingFields.has(key)).map(([key, value]) => <div key={key}>
      <span>{key}</span>
      {key === 'changes' || key === 'fileChanges' ? <FileChanges value={value} /> : <pre>{valueText(value)}</pre>}
    </div>)}
  </>
}
