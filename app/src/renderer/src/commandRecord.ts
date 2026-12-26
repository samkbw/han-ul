// 공식 세션 기록의 명령 실행 기록(<command-name>/config</command-name><command-message>…</command-message><command-args>…</command-args>)을
// 사용자가 실행한 명령 모양("/config model=haiku")으로 보인다. 기록에 있는 값만 쓴다. 명령 기록이 아니면 그대로 둔다.
const tag = (text: string, name: string): string | undefined => text.match(new RegExp(`<${name}>([^]*?)</${name}>`))?.[1]

export function commandRecord(text: string): string {
  const name = tag(text, 'command-name')
  if (name === undefined) return text
  const rest = text.replace(/<command-(name|message|args)>[\s\S]*?<\/command-\1>/g, '').trim()
  const args = tag(text, 'command-args')?.trim()
  const shown = [name.trim(), args].filter(Boolean).join(' ')
  return rest ? `${shown}\n${rest}` : shown
}
