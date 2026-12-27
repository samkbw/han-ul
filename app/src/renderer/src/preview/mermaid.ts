import { t } from '../../../shared/i18n'

const cache = new Map<string, Promise<string>>()
let queue: Promise<unknown> = Promise.resolve()
let nextId = 0

export function renderMermaid(source: string, dark: boolean): Promise<string> {
  const key = `${dark}:${source}`
  const cached = cache.get(key)
  if (cached) {
    cache.delete(key)
    cache.set(key, cached)
    return cached
  }

  const render = queue.then(async () => {
    const started = performance.now()
    const id = `hanul-mermaid-${++nextId}`
    const elapsed = () => `${Math.round(performance.now() - started)}ms`
    console.info(`[진단] [Preview] Mermaid 그리기 시작 ${id}`)
    try {
      const { default: mermaid } = await import('mermaid')
      // Mermaid shares configuration across renders, so theme changes and renders run in one queue.
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        theme: dark ? 'dark' : 'default',
        secure: ['secure', 'securityLevel', 'startOnLoad', 'suppressErrorRendering', 'maxTextSize', 'maxEdges',
          'theme', 'themeCSS', 'themeVariables', 'dompurifyConfig']
      })
      const { svg } = await mermaid.render(id, source)
      const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
      console.info(`[진단] [Preview] Mermaid 그리기 완료 ${id} ${elapsed()}`)
      return url
    } catch {
      console.error(`[Preview] Mermaid 그리기 오류 ${id} ${elapsed()}`)
      throw new Error(t('workspace:mermaidFailed'))
    }
  })
  queue = render.catch(() => undefined)
  cache.set(key, render)
  if (cache.size > 64) cache.delete(cache.keys().next().value!)
  return render
}
