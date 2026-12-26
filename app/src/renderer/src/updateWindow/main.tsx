import './progress.css'

const view = new URLSearchParams(window.location.search).get('update')
document.getElementById('progress-message')!.textContent = view === 'starting' ? '한울 시작 중…' : '업데이트 준비 중…'
document.getElementById('progress')!.hidden = false
