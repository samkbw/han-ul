import { t } from '../../../shared/i18n'
import { useEffect, useState, type RefObject } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { api, errText } from '../api'
import { relativeResource, sameResourceFolder } from './files'
import { MermaidView } from './MermaidView'

const DiagramBlock: NonNullable<Components['pre']> = ({ node, children, ...props }) => {
  const code = node?.children[0]
  if (code?.type === 'element' && code.tagName === 'code' &&
      /\blanguage-mermaid(?:\s|$)/i.test(String(code.properties.className ?? ''))) {
    const source = code.children.map(child => child.type === 'text' ? child.value : '').join('')
    return <MermaidView source={source} />
  }
  return <pre {...props}>{children}</pre>
}

function MarkdownImage({ projectId, path, alt, revision }: { projectId: string; path: string; alt?: string; revision: number }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let alive = true
    void api.invoke('browser.previewImage', projectId, path).then(value => { if (alive) setSrc(value) }).catch(e => {
      if (alive) {
        setSrc('')
        console.warn('[미리보기] 마크다운 이미지 오류', path, e)
      }
    })
    return () => { alive = false }
  }, [projectId, path, revision])
  return src ? <img src={src} alt={alt} /> : <span>{alt}</span>
}

export function MarkdownPreview({ format, projectId, path, revision, resources, onFile }: {
  format: 'markdown' | 'mermaid';
  projectId: string; path: string; revision: number; resources: RefObject<Set<string>>; onFile: (path: string) => void
}) {
  const [text, setText] = useState<string>()
  const [error, setError] = useState('')
  const register = (resource: string) => {
    if (!sameResourceFolder(path, resource)) return
    resources.current.add(resource)
    return () => { resources.current.delete(resource) }
  }
  useEffect(() => {
    let alive = true
    const started = performance.now()
    console.info(`[진단] [Preview] ${format} 읽기 시작 ${path}`)
    void api.invoke('fs.read', projectId, path).then(file => {
      if (alive) {
        setText(file.text)
        setError('')
        console.info(`[진단] [Preview] ${format} 읽기 완료 ${path} ${Math.round(performance.now() - started)}ms`)
      }
    }).catch(e => {
      if (alive) { setError(errText(e)); console.error(`[Preview] ${format} 읽기 오류 ${path} ${Math.round(performance.now() - started)}ms`, e) }
    })
    return () => { alive = false }
  }, [projectId, path, revision, format])
  if (error) return <div className="notice" role="alert">{error}</div>
  if (text === undefined) return <div className="notice" role="status">{t('workspace:openingPreview')}</div>
  if (format === 'mermaid') return <div className="code-preview-tab"><MermaidView source={text} /></div>
  return <div className="markdown file-markdown-preview"><Markdown remarkPlugins={[remarkGfm]} skipHtml components={{
    pre: DiagramBlock,
    a: ({ href, children }) => <a href={href} onClick={event => {
      event.preventDefault()
      const local = href && relativeResource(path, href)
      if (local) onFile(local)
      else if (href && /^https?:\/\//i.test(href)) void api.invoke('links.openWeb', href).catch(e => console.error('[미리보기] 링크 열기 오류', e))
    }}>{children}</a>,
    img: ({ src, alt }) => {
      const local = src && relativeResource(path, src)
      return local ? <TrackedImage key={local} projectId={projectId} path={local} alt={alt} revision={revision} register={register} /> : <span>{alt}</span>
    }
  }}>{text}</Markdown></div>
}

function TrackedImage({ register, ...image }: Parameters<typeof MarkdownImage>[0] & { register: (resource: string) => (() => void) | undefined }) {
  useEffect(() => register(image.path), [image.path, register])
  return <MarkdownImage {...image} />
}
