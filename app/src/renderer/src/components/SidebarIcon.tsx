export const sidebarTabs = {
  explorer: { label: '파일', icon: <path d="M2.5 5h5l2 2h8v8a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z" /> },
  search: { label: '검색', icon: <><circle cx="8.5" cy="8.5" r="5" /><path d="m12 12 4.5 4.5" /></> },
  git: { label: 'Git', icon: <><circle cx="5" cy="4" r="2" /><circle cx="5" cy="16" r="2" /><circle cx="13" cy="8" r="2" /><path d="M5 6v8m8-4c0 3-4 4-6 4" /></> },
  conversations: { label: '대화', icon: <path d="M4 4h12a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H8l-4 3v-3a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 4 4Zm2.5 5h7" /> },
  schedule: { label: '일정', icon: <><rect x="3" y="4" width="14" height="13" rx="2" /><path d="M6 2.5v3m8-3v3M3 8h14m-10 4h2m2 0h2" /></> },
  favorites: { label: '즐겨찾기', icon: <path d="m10 2.5 2.3 4.7 5.2.8-3.8 3.7.9 5.2-4.6-2.5-4.6 2.5.9-5.2L2.5 8l5.2-.8Z" /> }
}

export function SidebarIcon({ name }: { name: keyof typeof sidebarTabs | 'summary' }) {
  return <svg className="sidebar-icon" viewBox="0 0 20 20" aria-hidden="true">
    {name === 'summary' ? <>
      <path d="M18 9h-5l-2 2H9L7 9H2m0 0 2.5-5h5M2 9v6a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 18 15V9" />
      <circle cx="14.5" cy="5" r="3.5" /><path d="M14.5 3.3V5l1 1" />
    </> : sidebarTabs[name].icon}
  </svg>
}
