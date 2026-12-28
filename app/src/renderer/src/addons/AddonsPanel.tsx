// 애드온 목록: 왼쪽 메뉴·한울 미니·대화 아래에서 함께 쓴다.
import { t } from '../../../shared/i18n'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { ADDON_NAME_LIMIT, type Addon, type AddonRunResult } from '@shared/addons'
import { api, errText } from '../api'
import { CopyButton } from '../components/CopyButton'
import { Card } from './Card'
import { Details } from './Details'
import { SidebarIcon } from '../components/SidebarIcon'
import { useMenuDismiss } from '../useMenuDismiss'
import { addonRequest, openAddon, readAddons, useAddonData, type AddonContext } from './requests'
import './addons.css'

function scrollToEditor(node: HTMLDivElement | null) { node?.scrollIntoView({ block: 'nearest' }) }

type Editing = { ids?: string[]; addon: { id: string; name: string }; action: 'rename' | 'remove'; name: string }
type Run = { addon: Addon; result?: AddonRunResult }

export function AddonsPanel({ onClose, ...context }: AddonContext & { onClose?: () => void }) {
  const { data, error: listError } = useAddonData(readAddons)
  const [menu, setMenu] = useState<{ addon: Addon; x: number; y: number } | null>(null)
  const [editing, setEditing] = useState<Editing>()
  const [detail, setDetail] = useState<{ item: Addon; style: boolean }>()
  const [selection, select] = useState<{ action: 'export' | 'delete'; ids: string[] }>()
  const selected = selection?.ids
  const [help, showHelp] = useState(false)
  const [runs, setRuns] = useState<Run[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useMenuDismiss(!!menu, () => setMenu(null))

  function change(label: string, work: () => Promise<unknown>) {
    setError('')
    setBusy(true)
    void addonRequest(label, work).then(() => setEditing(undefined)).catch(e => setError(errText(e))).finally(() => setBusy(false))
  }
  function input(text: string) {
    setError('')
    try { context.onInput(text) } catch (e) { setError(errText(e)) }
  }
  function make(example: string) {
    try { context.onInput(example, true) } catch (e) { setError(errText(e)) }
  }
  function start(addon: Addon) {
    setError('')
    if (addon.kind !== 'script') { void openAddon(addon, context).catch(e => setError(errText(e))); return }
    const others = (runs: Run[]) => runs.filter(run => run.addon.id !== addon.id)
    setRuns(now => [...others(now), { addon }])
    void addonRequest('스크립트 실행', () => api.invoke('addons.run', addon.id))
      .then(result => setRuns(now => [...others(now), ...result ? [{ addon, result }] : []]))
      .catch(e => { setRuns(others); setError(errText(e)) })
  }
  const pick = (work: () => void) => () => { setMenu(null); work() }
  function choose(action?: 'export' | 'delete') {
    if (editing?.ids) setEditing(undefined)
    select(action && selection?.action !== action ? { action, ids: [] } : undefined)
  }
  function toggle(id: string) {
    if (!selection) return
    const { ids, action } = selection
    select({ action, ids: ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id] })
  }
  const items = data?.items ?? []

  return <section className="schedule-panel addons-panel" aria-label={t('common:addons')}>
    <header><strong className="addon-name"><SidebarIcon name="addons" />{t('common:addons')}</strong>
      <div className="advanced-explorer-tools">
        {([
          ['add', t('workspace:addon_add'), () => make('')],
          ['import', t('workspace:addonImport'), () => change('가져오기', () => api.invoke('addons.import'))],
          ['export', t('workspace:addonExport'), () => choose('export')],
          ['delete', t('common:delete'), () => choose('delete')],
          ['help', t('workspace:addon_help'), () => showHelp(!help)]
        ] as const).map(([icon, title, click]) => {
          const picking = icon === 'export' || icon === 'delete'
          return <button key={icon} disabled={busy || (picking && !items.length)} title={title} aria-label={title}
            aria-pressed={picking ? selection?.action === icon : undefined} onClick={click}><SidebarIcon name={icon} /></button>
        })}
      </div>
      {onClose && <button className="small" aria-label={t('workspace:collapseAddons')} onClick={onClose}>×</button>}</header>
    {help && <div className="addon-edit" style={{whiteSpace:'pre-line'}}>
      <p>{t('workspace:addon_steps')}</p>
      {(['workspace:addon_example0','workspace:addon_example1','workspace:addon_example2'] as const).map(key =>
        <button className="small" style={{whiteSpace:'normal'}} key={key} onClick={() => make(t(key))}>{t(key)}</button>)}
      <p>{t('workspace:addon_share')}</p>
      <p>{t('workspace:addon_password')}</p>
    </div>}
    {detail && <div ref={scrollToEditor} className="addon-card addon-edit">
      <Details {...detail} change={item => setDetail({ ...detail, item })}/>
      <div className="addon-actions"><button className="small" onClick={() => setDetail(undefined)}>{t('common:cancel')}</button>
      <button className="small primary" disabled={busy} onClick={() => change('저장', async () => {
        await api.invoke('addons.update', detail.item.id, detail.item); setDetail(undefined)
      })}>{t('common:save')}</button></div></div>}
    {data && !items.length && !data.broken.length && <p className="muted">{t('workspace:noAddons')}</p>}
    <div className="addons-grid">
      {items.map(addon => <div key={addon.id} className="addon-slot" style={{ gridColumn: 'span '+(addon.card?.columns ?? 2) }}
        draggable={!selected} onDragStart={e => e.dataTransfer.setData('application/x-hanul-addon', addon.id)}
        onDragOver={e => e.preventDefault()} onDrop={e => {
          e.preventDefault()
          const id = e.dataTransfer.getData('application/x-hanul-addon')
          const ids = items.map(a => a.id)
          if (!ids.includes(id) || id === addon.id) return
          const to = ids.indexOf(addon.id)
          ids.splice(ids.indexOf(id), 1); ids.splice(to, 0, id)
          change('순서 저장', () => api.invoke('addons.order', ids))
        }} onContextMenu={e => { e.preventDefault(); setMenu({ addon, x: e.clientX, y: e.clientY }) }}>
        <Card item={addon} disabled={runs.some(run => run.addon.id === addon.id && !run.result)} onClick={() => selected ? toggle(addon.id) : start(addon)} />
        {selected ? <input type="checkbox" aria-label={addon.name} checked={selected.includes(addon.id)} onChange={() => toggle(addon.id)} /> :
        <button className="addon-more" aria-label={t('workspace:addonMenu', { name: addon.name })} aria-haspopup="menu" onClick={e => {
          const rect = e.currentTarget.getBoundingClientRect()
          setMenu({ addon, x: rect.left, y: rect.bottom + 2 })
        }}>⋯</button>}
      </div>)}
      {data?.broken.map(({ id, error }) => <div key={id} className="addon-card addon-broken">
        <span title={error}>{t('workspace:addonBroken')}</span>
        <button className="small" onClick={() => setEditing({ addon: { id, name: id.slice(0, 8) }, action: 'remove', name: '' })}>{t('common:delete')}</button>
      </div>)}
    </div>
    {selection && selected && !editing?.ids && <div className="addon-actions">
      {selection.action === 'export' ?
        <button className="small" disabled={!selected.length || busy} onClick={() => change('내보내기', () => api.invoke('addons.exportMany', selected))}>{t('workspace:addonExport')}</button> :
        <button className="small" disabled={!selected.length || busy} onClick={() => setEditing({ action: 'remove', name: '', ids: selected, addon: { id: '', name: items.filter(a => selected.includes(a.id)).map(a => a.name).join(', ') } })}>{t('common:delete')}</button>}
      <button className="small" disabled={busy} onClick={() => choose()}>{t('common:cancel')}</button>
    </div>}
    {menu && createPortal(<div role="menu" className="tree-menu" style={{ left: Math.max(0, Math.min(menu.x, innerWidth-190)), top: Math.max(0, Math.min(menu.y, innerHeight-265)) }}>
      <button role="menuitem" onClick={pick(() => setDetail({ item: menu.addon, style: false }))}>{t('workspace:addon_details')}</button>
      <button role="menuitem" onClick={pick(() => setDetail({ item: menu.addon, style: true }))}>{t('workspace:addon_style')}</button>
      {menu.addon.kind === 'page' && <button role="menuitem" onClick={pick(() => { setError(''); void addonRequest('새 창', () => api.invoke('addons.openWindow', menu.addon.id)).catch(e => setError(errText(e))) })}>{t('workspace:addonNewWindow')}</button>}
      <button role="menuitem" onClick={pick(() => input(t('workspace:addonEditPrompt', { name: menu.addon.name })))}>{t('workspace:addonEditByChat')}</button>
      <button role="menuitem" onClick={pick(() => setEditing({ addon: menu.addon, action: 'rename', name: menu.addon.name }))}>{t('workspace:rename')}</button>
      <button role="menuitem" onClick={pick(() => change('내보내기', () => api.invoke('addons.export', menu.addon.id)))}>{t('workspace:addonExport')}</button>
      <div className="menu-sep" role="separator" />
      <button role="menuitem" onClick={pick(() => setEditing({ addon: menu.addon, action: 'remove', name: '' }))}>{t('common:delete')}</button>
    </div>, document.body)}
    {editing?.action === 'rename' && <form className="addon-card addon-edit" onSubmit={e => {
      e.preventDefault()
      change('이름 바꾸기', () => api.invoke('addons.rename', editing.addon.id, editing.name))
    }}>
      <label>{t('workspace:name')} <input autoFocus value={editing.name} maxLength={ADDON_NAME_LIMIT} onChange={e => setEditing({ ...editing, name: e.target.value })} /></label>
      <div className="addon-actions"><button type="button" className="small" disabled={busy} onClick={() => setEditing(undefined)}>{t('common:cancel')}</button>
        <button className="small primary" disabled={busy || !editing.name.trim()}>{t('common:save')}</button></div>
    </form>}
    {editing?.action === 'remove' && <div className="addon-card addon-edit">
      <span>{t('workspace:confirmRemoveAddon', { name: editing.addon.name })}</span>
      <div className="addon-actions"><button className="small" disabled={busy} onClick={() => setEditing(undefined)}>{t('common:cancel')}</button>
        <button className="small" disabled={busy} onClick={() => change('삭제', async () => { for (const id of editing.ids ?? [editing.addon.id]) await api.invoke('addons.remove', id); select(undefined) })}>{t('common:delete')}</button></div>
    </div>}
    {runs.map(run => <AddonResult key={run.addon.id} run={run} onInput={input} onClose={() => setRuns(now => now.filter(item => item !== run))} onStop={() => {
      void addonRequest('중지', () => api.invoke('addons.stop', run.addon.id)).catch(e => setError(errText(e)))
    }} />)}
    {(error || listError) && <p className="error-text" role="alert">{error || listError}</p>}
  </section>
}

function AddonResult({ run: { addon, result }, onInput, onClose, onStop }: { run: Run; onInput: (text: string) => void; onClose: () => void; onStop: () => void }) {
  if (!result) return <div className="addon-card addon-edit" role="status">
    <span>{t('workspace:addonRunning', { name: addon.name })}</span>
    <div className="addon-actions"><button className="small" onClick={onStop}>{t('workspace:addonStop')}</button></div>
  </div>
  const output = result.output.trim()
  const failed = !result.stopped && result.exitCode !== 0
  return <div className="addon-card addon-edit" role="status">
    <strong>{result.stopped ? t('workspace:addonStopped', { name: addon.name }) : failed ? t('workspace:addonFailed', { name: addon.name, code: result.exitCode ?? '-' }) : addon.name}</strong>
    {output ? <pre className="addon-output">{output}</pre> : !result.stopped && !failed && <p className="muted">{t('workspace:addonNoOutput')}</p>}
    {result.error.trim() && <pre className="addon-output error-text">{result.error.trim()}</pre>}
    <div className="addon-actions">
      {output && <><button className="small" onClick={() => onInput(output)}>{t('workspace:addonInsert')}</button><CopyButton text={output} label={t('chat:copy')} className="small" /></>}
      <button className="small" onClick={onClose}>{t('common:close')}</button>
    </div>
  </div>
}
