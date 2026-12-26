// electron-vite(vite)가 '?raw'로 가져온 파일을 글자로 넣어 준다
declare module '*?raw' {
  const text: string
  export default text
}
