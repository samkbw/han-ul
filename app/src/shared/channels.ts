// 메인과 창이 함께 쓰는 채널 이름. preload가 불러오므로 다른 모듈을 가져오지 않는다.
/** 본체 → 화면 이벤트 */
export const FS_CHANGED_EVENT = 'fs.changed'
export const GIT_CHANGED_EVENT = 'git.changed'
export const WINDOW_FRAME_EVENT = 'window.frame'
/** 창 설정(고정·실행할 때 열 창 등)이 바뀌었을 때 각 창에 그 창 상태를 알림 */
export const WINDOW_STATE_EVENT = 'window.state'
/** 다른 창(설정 창 등)에서 앱 설정이 바뀜: theme 테마, workspace 미니 작업 폴더, fonts 글꼴, display 간격·움직임, zoom 배율, language 표시 언어·언어 팩 */
export const SETTINGS_CHANGED_EVENT = 'settings.changed'
/** 본체 → 화면: '한울로 열기'로 받은 경로가 있다(window.takeOpenPaths로 가져간다) */
export const OPEN_PATHS_EVENT = 'window.openPaths'
/** 화면 → 본체: 이 창의 배정(종류·방)을 기다려 받는다. 미리 만들어 둔 창(예비 창)은 꺼낼 때 배정된다 */
export const DISPLAY_LANGUAGE_CHANNEL = 'app.displayLanguage'
export const WINDOW_ASSIGNMENT_CHANNEL = 'window.assignment'
export const WINDOW_RENDERED_CHANNEL = 'window.rendered'
export const CHAT_EVENT = 'chat.event'
export const SUBAGENT_TRANSCRIPT_EVENT = 'chat.subagentTranscript.event'
export const PERMISSION_EVENT = 'permission.event'
export const TAB_PERMISSION_EVENT = 'permission.tabs'
/** 본체 → 화면 확인 요청: 한울 확인 팝업으로 묻고 'confirm.answer'로 답한다 */
export const CONFIRM_EVENT = 'confirm.request'
export const OPEN_CONVERSATION_EVENT = 'notify.open'
export const GIT_CLONE_EVENT = 'git.clone'
export const TERMINAL_EVENT = 'terminal.event'
export const BROWSER_EVENT = 'browser.event'
export const SCHEDULE_EVENT = 'schedule.changed'
export const OPEN_SCHEDULE_NOTICE_EVENT = 'schedule.openNotice'
export const ADDONS_EVENT = 'addons.changed'
/** 본체 → 화면: 애드온이 입력창에 넣거나 바로 보낼 글 */
export const ADDON_INPUT_EVENT = 'addons.input'
/** 애드온 화면(window.hanul) → 본체 */
export const ADDON_CALL_CHANNEL = 'addon.call'
export const MESSENGER_EVENT = 'messenger.changed'
export const START_SCHEDULE_EVENT = 'schedule.startRequested'
export const OPEN_MESSENGER_ROOM_EVENT = 'messenger.openRoom'
/** 따로 창으로 열린 방 번호 목록(방 창이 열리거나 닫힐 때 모든 창에) */
export const ROOM_WINDOWS_EVENT = 'messenger.roomWindows'
export const UPDATE_STATE_CHANNEL = 'update.state'
export const UPDATE_STATE_EVENT = 'update.changed'
export const UPDATE_CHECK_CHANNEL = 'update.check'
export const UPDATE_DEFER_CHANNEL = 'update.defer'
export const UPDATE_RELEASE_CHANNEL = 'update.release'
export const UPDATE_RESTART_CHANNEL = 'update.restart'
export const UPDATE_CLOSE_CHANNEL = 'update.close'
export const UPDATE_SETTINGS_CHANNEL = 'update.settings'
export const CHAT_TABS_EVENT = 'chat.tabs.changed'
