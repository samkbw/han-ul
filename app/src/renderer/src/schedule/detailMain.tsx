import { createRoot } from 'react-dom/client'
import '../styles.css'
import { ScheduleDetailWindow } from './ScheduleDetailWindow'
import { startRenderer } from '../i18n'

void startRenderer(() => {
  const query = new URLSearchParams(location.search)
  createRoot(document.getElementById('root')!).render(
    <ScheduleDetailWindow id={query.get('id') ?? ''} date={query.get('date') ?? ''} />
  )
})
