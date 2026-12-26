import { createRoot } from 'react-dom/client'
import '../styles.css'
import { ScheduleDetailWindow } from './ScheduleDetailWindow'

const query = new URLSearchParams(location.search)
createRoot(document.getElementById('root')!).render(
  <ScheduleDetailWindow id={query.get('id') ?? ''} date={query.get('date') ?? ''} />
)
