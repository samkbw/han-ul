// npm 패키지가 아니라 앱에 직접 포함한 자산(글꼴 등)의 라이선스 고지. 원문은 자산 옆 파일을 그대로 넣는다
import type { PackageLicense } from '../../shared/help'
import pretendardOfl from '../../renderer/src/assets/fonts/Pretendard-OFL.txt?raw'

import nsisLicense from '../../../build/nsis/LICENSE?raw'
import nsisSource from '../../../build/nsis/SOURCE.md?raw'

export const BUNDLED_ASSET_LICENSES: PackageLicense[] = [
  { name: 'electron-builder (NSIS 템플릿)', version: '26.18.0', license: 'MIT', documents: [{ file: 'SOURCE.md', text: nsisSource }, { file: 'LICENSE', text: nsisLicense }] },
  { name: 'Pretendard (글꼴)', version: '1.3.9', license: 'OFL-1.1', documents: [{ file: 'LICENSE', text: pretendardOfl }] },
]
