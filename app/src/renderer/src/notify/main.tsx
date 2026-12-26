import '../styles.css'
import './notice.css'
import { createRoot } from 'react-dom/client'
import { NoticeList } from './NoticeList'

createRoot(document.getElementById('root')!).render(<NoticeList />)
