// 작업 시작 직전 내용과 지금 내용의 줄 수 차이(+추가 −삭제). 같은 앞뒤 줄을 뺀 나머지를 LCS로 센다.
// 남은 부분이 너무 크면(계산이 무거우면) 숫자를 만들지 않는다(틀린 숫자 대신 생략).
const MAX_CELLS = 4_000_000

export function lineDiffCounts(before: string, after: string): [added: number, deleted: number] | undefined {
  if (before === after) return [0, 0]
  const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const a = lines(before), b = lines(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length, endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const n = endA - start, m = endB - start
  if (!n || !m) return [m, n]
  if (n * m > MAX_CELLS) return undefined
  let previous = new Uint32Array(m + 1), row = new Uint32Array(m + 1)
  for (let i = 1; i <= n; i++) {
    const line = a[start + i - 1]
    for (let j = 1; j <= m; j++) {
      row[j] = line === b[start + j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], row[j - 1])
    }
    ;[previous, row] = [row, previous]
  }
  const common = previous[m]
  return [m - common, n - common]
}
