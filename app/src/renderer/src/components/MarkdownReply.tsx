import { t } from '../../../shared/i18n'
import { createContext, memo, useContext, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Provider } from '@shared/ipc-types'
import { classifyLink, markdownFileLinks } from '@shared/presentation'
import { closedPreviewFence } from '../preview/files'
import { HtmlBlockPreview, OpenCodePreview } from '../preview/HtmlBlockPreview'
import { MermaidView } from '../preview/MermaidView'
import { CopyButton } from './CopyButton'
import { ReplyLink } from './LinkMenu'

const MarkdownSource = createContext('')
type LinkHandlers = Pick<React.ComponentProps<typeof ReplyLink>, 'onFile' | 'onError'>
const MarkdownLinks = createContext<LinkHandlers | null>(null)

const ReplyAnchor: NonNullable<Components['a']> = ({ href = '', children }) => {
  const handlers = useContext(MarkdownLinks)!
  return <ReplyLink key={href} href={href} {...handlers}>{children}</ReplyLink>
}

function codeBlock(provider: Provider): NonNullable<Components['pre']> {
  return function CodeBlock({ node, children, ...props }) {
    const markdown = useContext(MarkdownSource)
    const openPreview = useContext(OpenCodePreview)
    const code = node?.children[0]
    if (code?.type !== 'element' || code.tagName !== 'code') return <pre {...props}>{children}</pre>
    const source = code.children.map(child => child.type === 'text' ? child.value : '').join('')
    const language = String(code.properties.className ?? '').match(/\blanguage-(\S+)/)?.[1]
    const isPatch = /^(diff|patch)$/i.test(language ?? '') ||
      /^(diff --git |((Index:|diff) [^<\n]*\n|=+\n)*--- .*\n\+\+\+ )/.test(source)
    const text = provider === 'codex' ? source.replace(/\n$/, '') : isPatch ? source : source.trimEnd()
    const original = <div className={`chat-code-block ${provider}`}>
      <div className="chat-code-actions">
        {provider === 'codex' && language && <span>{language}</span>}
        <CopyButton text={text} label={t('chat:copyCode')} copiedLabel={provider === 'codex' ? t('chat:copied') : undefined} className="chat-code-copy" />
      </div>
      <pre {...props}>{children}</pre>
    </div>
    const format = language?.toLowerCase()
    const position = node?.position
    if (openPreview === undefined || (format !== 'mermaid' && format !== 'html') ||
        position?.start.offset === undefined || position.end.offset === undefined ||
        !closedPreviewFence(markdown, position.start.offset, position.end.offset, source)) return original
    if (format === 'mermaid') return <MermaidView source={source} code={original}
      onEnlarge={openPreview ? () => openPreview({ format, source }) : undefined} />
    return <HtmlCodeBlock key={source} source={source} openPreview={openPreview}>{original}</HtmlCodeBlock>
  }
}

function HtmlCodeBlock({ source, openPreview, children }: {
  source: string; openPreview: Exclude<React.ContextType<typeof OpenCodePreview>, undefined>; children: React.ReactNode
}) {
  const [showHtml, setShowHtml] = useState(false)
  return <div>
    <div className="preview-code-actions">
      <button type="button" className="small" disabled={openPreview === false} aria-expanded={openPreview === null ? showHtml : undefined}
        onClick={() => openPreview ? openPreview({ format: 'html', source }) : setShowHtml(value => !value)}>
        {openPreview === null && showHtml ? t('chat:closePreview') : 'Preview'}
      </button>
    </div>
    {children}
    {openPreview === null && showHtml && <div className="chat-html-preview"><HtmlBlockPreview source={source} /></div>}
  </div>
}

const codeBlocks = { claude: codeBlock('claude'), codex: codeBlock('codex') }

export const MarkdownReply = memo(function MarkdownReply({ text, onFile, onError, copyCode }: LinkHandlers & { text: string; copyCode?: Provider }) {
  const markdown = markdownFileLinks(text)
  return <MarkdownSource.Provider value={markdown}><MarkdownLinks.Provider value={{ onFile, onError }}><div className="markdown"><Markdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={url => classifyLink(url) === 'blocked' ? '' : url} components={{
    pre: copyCode ? codeBlocks[copyCode] : undefined,
    a: ReplyAnchor,
    img: ({ alt }) => <span>{alt}</span>
  }}>{markdown}</Markdown></div></MarkdownLinks.Provider></MarkdownSource.Provider>
})
