import '../styles.css'
import './notice.css'
import { createRoot } from 'react-dom/client'
import { NoticeList } from './NoticeList'
import { startRenderer } from '../i18n'

void startRenderer(() => {
  createRoot(document.getElementById('root')!).render(<NoticeList />)
})
