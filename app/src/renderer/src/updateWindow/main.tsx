import './progress.css'
import { startRenderer } from '../i18n'
import { progressMessage } from './progressMessage'

void startRenderer(() => {
  const view = new URLSearchParams(window.location.search).get('update')
  document.getElementById('progress-message')!.textContent = progressMessage(view)
  document.getElementById('progress')!.hidden = false
})
