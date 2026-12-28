// 대화 탭을 닫아도 같은 창에서 다시 열면 펼침 상태를 복원한다.
const choices = new Map<string, Set<string>>()

export function claudeExpanded(scope: string, key: string) {
  return choices.get(scope)?.has(key) ?? false
}

export function toggleClaude(scope: string, key: string) {
  const open = choices.get(scope) ?? new Set<string>()
  if (open.has(key)) open.delete(key)
  else open.add(key)
  choices.delete(scope)
  choices.set(scope, open)
  if (choices.size > 50) choices.delete(choices.keys().next().value!)
}
