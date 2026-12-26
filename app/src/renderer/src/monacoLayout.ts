// Monaco 설명글·우클릭 메뉴를 창 전체(body)에 붙인다(VS Code와 같게).
// 기본값은 편집기 상자 안이라, 한울의 편집기 칸이 바깥을 잘라 설명글이 버튼을 덮었다.
// 명령 팔레트 위치(mainContainer·activeContainer)는 원래대로 편집기 기준이다.
import * as monaco from 'monaco-editor'

const noEvent = () => ({ dispose() { /* 알릴 일 없음 */ } })
const editorBox = () => {
  const editors = monaco.editor.getEditors()
  return (editors.find(editor => editor.hasTextFocus()) ?? editors[0])?.getContainerDomNode() ?? document.body
}
const area = (element: HTMLElement) => ({ width: element.clientWidth, height: element.clientHeight })

const layoutService = {
  get mainContainer() { return editorBox() },
  get activeContainer() { return editorBox() },
  get mainContainerDimension() { return area(editorBox()) },
  get activeContainerDimension() { return area(editorBox()) },
  get containers() { return monaco.editor.getEditors().map(editor => editor.getContainerDomNode()) },
  /** 설명글·메뉴가 붙는 곳 */
  getContainer: () => document.body,
  whenContainerStylesLoaded: () => undefined,
  focus: () => monaco.editor.getEditors().find(editor => editor.hasWidgetFocus())?.focus(),
  onDidLayoutMainContainer: noEvent, onDidLayoutActiveContainer: noEvent, onDidLayoutContainer: noEvent,
  onDidChangeActiveContainer: noEvent, onDidAddContainer: noEvent,
  mainContainerOffset: { top: 0, quickPickTop: 0 }, activeContainerOffset: { top: 0, quickPickTop: 0 }
}

/**
 * 모델·편집기를 만들기 전에 한 번 부른다. Monaco 공식 API(editor.create의 override 인자)는
 * 처음 만드는 편집기에서만 서비스를 정하므로, 보이지 않는 편집기를 하나 만들었다 바로 닫는다.
 */
export function useBodyForHovers(): void {
  const host = document.createElement('div')
  monaco.editor.create(host, {}, { layoutService }).dispose()
  console.info('[편집기] 설명글·메뉴를 창 전체에 붙임')
}
