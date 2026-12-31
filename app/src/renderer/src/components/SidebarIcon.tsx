import { t } from '../../../shared/i18n'

/** 한울 로고의 꽃잎 하나. 애드온은 새로 붙는 꽃잎(채운 것)이다 */
const petal = 'M0-1.6C3-4.2 2.8-6.6 0-8.8-2.8-6.6-3-4.2 0-1.6Z'

export const sidebarTabs = {
  explorer: { get label() { return t('workspace:files') }, icon: <path d="M2.5 5h5l2 2h8v8a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z" /> },
  search: { get label() { return t('main:search') }, icon: <><circle cx="8.5" cy="8.5" r="5" /><path d="m12 12 4.5 4.5" /></> },
  git: { label: 'Git', icon: <><circle cx="5" cy="4" r="2" /><circle cx="5" cy="16" r="2" /><circle cx="13" cy="8" r="2" /><path d="M5 6v8m8-4c0 3-4 4-6 4" /></> },
  conversations: { get label() { return t('common:chat') }, icon: <path d="M4 4h12a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H8l-4 3v-3a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 4 4Zm2.5 5h7" /> },
  schedule: { get label() { return t('common:schedule') }, icon: <><rect x="3" y="4" width="14" height="13" rx="2" /><path d="M6 2.5v3m8-3v3M3 8h14m-10 4h2m2 0h2" /></> },
  addons: { get label() { return t('common:addons') }, icon: <>{[135, 225, 315].map(angle => <path key={angle} transform={`translate(9 11) rotate(${angle})`} d={petal} />)}
    <path className="sidebar-icon-fill" transform="translate(10.8 9.2) rotate(45)" d={petal} /></> }
}

const tools = {
  add: <path d="M3 10h14M10 3v14" />,
  file: <path d="M9.5 17.5h-4a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1H11L15.5 7v2.5M11 2.5V7h4.5M14.5 12v6m-3-3h6" />,
  folder: <path d="M9.5 16h-6a1 1 0 0 1-1-1V5h5l2 2h8v3M14.5 12v6m-3-3h6" />,
  refresh: <path d="M16 7a6 6 0 1 0 0 6m0-10v4h-4" />,
  fold: <><rect x="2.5" y="6.5" width="11" height="11" rx="1.5" /><path d="M5.5 12h5M6.5 3.5H15a1.5 1.5 0 0 1 1.5 1.5v8.5" /></>,
  more: <path strokeWidth="2.4" d="M4 10h.01M10 10h.01M16 10h.01" />,
  import: <path d="M2.5 9v8h15V9M10 2v11M6 9l4 4 4-4" />,
  export: <path d="M2.5 9v8h15V9M10 13V2M6 6l4-4 4 4" />,
  delete: <path d="M2.5 5h15M7 5V2.5h6V5M4.5 5l1 12.5h9L15.5 5M8.5 8v6m3-6v6" />,
  help: <><circle cx="10" cy="10" r="8" /><path d="M7.5 7.5a2.5 2.5 0 1 1 4 2c-1 .7-1.5 1-1.5 2.2M10 14.5h.01" /></>
}

export function SidebarIcon({ name }: { name: keyof typeof sidebarTabs | keyof typeof tools | 'summary' }) {
  return <svg className="sidebar-icon" viewBox="0 0 20 20" aria-hidden="true">
    {name === 'summary' ? <>
      <path d="M18 9h-5l-2 2H9L7 9H2m0 0 2.5-5h5M2 9v6a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 18 15V9" />
      <circle cx="14.5" cy="5" r="3.5" /><path d="M14.5 3.3V5l1 1" />
    </> : name in tools ? tools[name as keyof typeof tools] : sidebarTabs[name as keyof typeof sidebarTabs].icon}
  </svg>
}
