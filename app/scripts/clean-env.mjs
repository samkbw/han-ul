// 시험·개발용으로 앱을 띄울 때, 바탕화면에서 연 것과 같은 환경으로 만든다.
// Claude Code 안(터미널·작업)에서 띄우면 Claude Code가 자기 하위 작업에 넣는 값이 넘어와
// 한울이 띄운 Claude가 "하위 작업"으로 동작한다(예: 대화 기록 저장 꺼짐). 그 값들과
// ELECTRON_RUN_AS_NODE(있으면 Electron이 Node로 떠서 창이 안 뜸)를 뺀다.
const PARENT_ONLY = /^(CLAUDECODE|CLAUDE_CODE_[A-Z0-9_]+|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_VERSION|ELECTRON_RUN_AS_NODE)$/i

export function cleanEnv(base = process.env) {
  const env = {}
  for (const [key, value] of Object.entries(base)) if (!PARENT_ONLY.test(key)) env[key] = value
  return env
}
