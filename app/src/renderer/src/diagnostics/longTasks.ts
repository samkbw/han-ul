// 화면 멈춤 측정: 브라우저 기본 longtask 감시로 50ms 넘게 멈춘 순간만 로그에 남긴다(평소엔 비용 없음).
// 1초 안에 여러 번 생기면 묶어서 한 줄로 남겨 로그가 불어나지 않게 한다.
export function watchLongTasks(): void {
  if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('longtask')) return
  let count = 0, total = 0, longest = 0, timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    timer = undefined
    console.info(`[진단] longtask ${count}회 합계 ${Math.round(total)}ms 최장 ${Math.round(longest)}ms`)
    count = 0; total = 0; longest = 0
  }
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) { count++; total += entry.duration; longest = Math.max(longest, entry.duration) }
    timer ??= setTimeout(flush, 1000)
  }).observe({ type: 'longtask', buffered: true })
}

// 메모리 측정: 1분마다 JS 메모리·화면 요소 수·편집기 모델 수를 한 줄로 남긴다(값 읽기만 해서 비용 거의 없음).
export function watchMemory(countModels: () => number): void {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }).memory
  const sample = () => {
    const mb = (n: number) => Math.round(n / 1024 / 1024)
    console.info(`[진단] memory js ${memory ? `${mb(memory.usedJSHeapSize)}/${mb(memory.totalJSHeapSize)}MB` : '-'} dom ${document.getElementsByTagName('*').length} models ${countModels()}`)
  }
  sample()
  setInterval(sample, 60000)
}

// 원인 측정: 브라우저 기본 long-animation-frame으로 100ms 넘게 걸린 프레임의 원인(스크립트·함수·배치·그리기 시간)을 남긴다.
export function watchSlowFrames(): void {
  if (!PerformanceObserver.supportedEntryTypes?.includes('long-animation-frame')) return
  type Script = { sourceFunctionName?: string; sourceURL?: string; sourceCharPosition?: number; invoker?: string; duration: number; forcedStyleAndLayoutDuration?: number }
  type Frame = PerformanceEntry & { renderStart: number; styleAndLayoutStart: number; blockingDuration: number; scripts: Script[] }
  new PerformanceObserver(list => {
    for (const entry of list.getEntries() as Frame[]) {
      if (entry.duration < 100) continue
      const end = entry.startTime + entry.duration
      const render = entry.renderStart ? Math.round(end - entry.renderStart) : 0
      const layout = entry.styleAndLayoutStart ? Math.round(end - entry.styleAndLayoutStart) : 0
      const scripts = [...entry.scripts].sort((a, b) => b.duration - a.duration).slice(0, 3)
        .map(s => `${s.invoker ?? ''}|${s.sourceFunctionName || '-'}@${(s.sourceURL ?? '').split('/').pop()}:${s.sourceCharPosition ?? ''} ${Math.round(s.duration)}ms 강제배치${Math.round(s.forcedStyleAndLayoutDuration ?? 0)}ms`)
      console.info(`[진단] slowframe ${Math.round(entry.duration)}ms 그리기${render}ms 배치${layout}ms 요소${document.getElementsByTagName('*').length} ${scripts.join(' / ')}`)
    }
  }).observe({ type: 'long-animation-frame', buffered: true })
}
