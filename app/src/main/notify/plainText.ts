// 알림 카드에 넣을 답변: 대화 화면과 같은 Markdown 파서로 읽어 글자만 남긴다
import { fromMarkdown } from 'mdast-util-from-markdown'
import { toString } from 'mdast-util-to-string'

export const plainText = (markdown: string): string =>
  fromMarkdown(markdown).children.flatMap(node => node.type === 'list' ? node.children : [node])
    .map(node => toString(node)).filter(text => text.trim()).join(' ')
