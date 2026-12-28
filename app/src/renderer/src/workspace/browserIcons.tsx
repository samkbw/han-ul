// 브라우저 탭 도구줄 아이콘(왼쪽 칸 아이콘과 같은 20칸 선 그림)
const paths = {
  star: <path d="m10 2 2.45 5 5.55.8-4 3.9.95 5.5L10 14.6l-4.95 2.6.95-5.5-4-3.9L7.55 7Z" />,
  back: <path d="M12.5 4 6.5 10l6 6" />,
  forward: <path d="m7.5 4 6 6-6 6" />,
  reload: <path d="M16 10a6 6 0 1 1-1.8-4.3M16 3.5v3.2h-3.2" />,
  stop: <path d="m5 5 10 10M15 5 5 15" />,
  lock: <><rect x="4.5" y="9" width="11" height="8" rx="1.5" /><path d="M7 9V6.5a3 3 0 0 1 6 0V9" /></>,
  globe: <><circle cx="10" cy="10" r="7" /><path d="M3 10h14M10 3c2 2 3 4.5 3 7s-1 5-3 7c-2-2-3-4.5-3-7s1-5 3-7" /></>,
  devTools: <path d="m7 6-4 4 4 4m6-8 4 4-4 4m-2.5-10-1 12" />,
  openFile: <><path d="M11 2.5H5.5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V7Z" /><path d="M11 2.5V7h4.5M8 13.5l4-4m-3 0h3v3" /></>,
  external: <path d="M11 3.5h5.5V9M16.5 3.5 9 11M14.5 12v3.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1H8" />,
  warning: <><path d="M10 3 2.5 16.5h15Z" /><path d="M10 8v4m0 2.2v.1" /></>
}
export type BrowserIconName = keyof typeof paths

export function BrowserIcon({ name, className = 'browser-icon' }: { name: BrowserIconName; className?: string }) {
  return <svg className={className} viewBox="0 0 20 20" aria-hidden="true">{paths[name]}</svg>
}
