// 알림 카드에 넣을 답변: 대화 화면과 같은 GFM 문법으로 읽어 글자만 남긴다
import type { Nodes } from 'mdast'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { toString } from 'mdast-util-to-string'
import { gfm } from 'micromark-extension-gfm'

/** 안에 든 것이 줄·칸으로 나뉘는 묶음. 문단·제목·칸 안의 굵게·링크 등은 이어진 글이라 띄우지 않는다 */
const blocks = new Set<Nodes['type']>(['root', 'blockquote', 'list', 'listItem', 'table', 'tableRow', 'footnoteDefinition'])

const text = (node: Nodes): string => {
  if (node.type === 'break') return ' '
  if (!('children' in node)) return toString(node)
  const parts = node.children.map(text)
  return blocks.has(node.type) ? parts.filter(part => part.trim()).join(' ') : parts.join('')
}

export const plainText = (markdown: string): string =>
  text(fromMarkdown(markdown, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })).trim()
