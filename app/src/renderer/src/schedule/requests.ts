export async function scheduleRequest<T>(label: string, request: () => Promise<T>): Promise<T> {
  const start = performance.now()
  const elapsed = () => Math.round(performance.now() - start)
  console.info(`[일정] ${label} 시작`)
  try {
    const result = await request()
    console.info(`[일정] ${label} 완료 ${elapsed()}ms`)
    return result
  } catch (error) {
    console.info(`[일정] ${label} 오류 ${elapsed()}ms`, error)
    throw error
  }
}
