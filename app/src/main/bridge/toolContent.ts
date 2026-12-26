/** 글 말고 이미지도 돌려주는 도구 결과(MCP 공식 content 형식 그대로) */
export class ToolContent {
  constructor(readonly content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[]) {}
}
