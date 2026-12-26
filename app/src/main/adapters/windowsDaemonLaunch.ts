import { createRequire } from 'node:module'

function bindLaunch() {
  const koffi = createRequire(__filename)('koffi') as typeof import('koffi')
  const security = koffi.load('advapi32.dll')
  const kernel = koffi.load('kernel32.dll')
  const startup = koffi.struct('HanulDaemonStartupInfo', {
    cb: 'uint32_t', reserved: 'void *', desktop: 'void *', title: 'void *',
    x: 'uint32_t', y: 'uint32_t', width: 'uint32_t', height: 'uint32_t',
    columns: 'uint32_t', rows: 'uint32_t', fill: 'uint32_t', flags: 'uint32_t',
    show: 'uint16_t', reservedSize: 'uint16_t', reservedData: 'void *',
    stdin: 'void *', stdout: 'void *', stderr: 'void *'
  })
  const processInfo = koffi.struct('HanulDaemonProcessInfo', {
    process: 'void *', thread: 'void *', pid: 'uint32_t', threadId: 'uint32_t'
  })
  const openLevel = security.func('int __stdcall SaferCreateLevel(uint32_t, uint32_t, uint32_t, _Out_ void **, void *)')
  const computeToken = security.func('int __stdcall SaferComputeTokenFromLevel(void *, void *, _Out_ void **, uint32_t, void *)')
  const closeLevel = security.func('int __stdcall SaferCloseLevel(void *)')
  const createProcess = security.func('int __stdcall CreateProcessAsUserW(void *, str16, void *, void *, void *, int, uint32_t, void *, str16, const HanulDaemonStartupInfo *, _Out_ HanulDaemonProcessInfo *)')
  const close = kernel.func('int __stdcall CloseHandle(void *)')
  const lastError = kernel.func('uint32_t __stdcall GetLastError()')
  const currentProcess = kernel.func('void * __stdcall GetCurrentProcess()')
  const openToken = security.func('int __stdcall OpenProcessToken(void *, uint32_t, _Out_ void **)')
  const tokenInfo = security.func('int __stdcall GetTokenInformation(void *, int, _Out_ uint32_t *, uint32_t, _Out_ uint32_t *)')
  const label = koffi.struct('HanulTokenMandatoryLabel', { sid: 'void *', attributes: 'uint32_t' })
  const sidFromString = security.func('int __stdcall ConvertStringSidToSidW(str16, _Out_ void **)')
  const sidSize = security.func('uint32_t __stdcall GetLengthSid(void *)')
  const free = kernel.func('void * __stdcall LocalFree(void *)')
  const setTokenInfo = security.func('int __stdcall SetTokenInformation(void *, int, const HanulTokenMandatoryLabel *, uint32_t)')
  const wait = kernel.func('uint32_t __stdcall WaitForSingleObject(void *, uint32_t)')
  const exitCode = kernel.func('int __stdcall GetExitCodeProcess(void *, _Out_ uint32_t *)')
  const terminate = kernel.func('int __stdcall TerminateProcess(void *, uint32_t)')
  return { openLevel, computeToken, closeLevel, createProcess, close, lastError, startupSize: koffi.sizeof(startup),
    currentProcess, openToken, tokenInfo, free, sidFromString, sidSize, setTokenInfo, labelSize: koffi.sizeof(label), wait, exitCode, terminate }
}

let launch: ReturnType<typeof bindLaunch> | undefined

export function windowsDaemonNeedsRestrictedToken(): boolean {
  const { currentProcess, openToken, tokenInfo, close, lastError } = launch ??= bindLaunch()
  const TOKEN_QUERY = 0x0008
  const TokenElevation = 20
  const token: (bigint | null)[] = [null]
  if (!openToken(currentProcess(), TOKEN_QUERY, token)) throw new Error(`OpenProcessToken failed: ${lastError()}`)
  try {
    const elevated = [0]
    if (!tokenInfo(token[0], TokenElevation, elevated, 4, [0])) throw new Error(`GetTokenInformation failed: ${lastError()}`)
    return elevated[0] !== 0
  } finally { close(token[0]) }
}

export class DaemonCommandExit extends Error {
  constructor(readonly code: number, detail?: string) { super(detail || `Codex daemon command exited with code ${code}`) }
}

/** Run the official launcher with restricted groups, medium integrity and no console. */
export async function startRestrictedDaemon(bin: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  const { openLevel, computeToken, closeLevel, createProcess, close, lastError, startupSize, free, sidFromString, sidSize, setTokenInfo, labelSize, wait, exitCode, terminate } = launch ??= bindLaunch()
  const SAFER_SCOPEID_MACHINE = 1
  const SAFER_LEVELID_NORMALUSER = 0x20000
  const SAFER_LEVEL_OPEN = 1
  const CREATE_NO_WINDOW = 0x08000000
  const CREATE_UNICODE_ENVIRONMENT = 0x400
  const level: (bigint | null)[] = [null]
  const token: (bigint | null)[] = [null]
  const mediumSid: (bigint | null)[] = [null]
  const child: { process?: bigint; thread?: bigint } = {}

  // Windows parses one mutable command line. Quote each argument and escape backslashes before quotes.
  const command = [bin, ...args].map(arg => '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"').join(' ')
  const commandLine = Buffer.from(command + '\0', 'utf16le')
  const entries = Object.keys(env).filter(key => env[key] !== undefined)
  entries.sort((left, right) => {
    const a = left.toUpperCase()
    const b = right.toUpperCase()
    return a < b ? -1 : Number(a > b)
  })
  const environment = Buffer.from(entries.map(key => key + '=' + env[key]).join('\0') + '\0\0', 'utf16le')

  if (!openLevel(SAFER_SCOPEID_MACHINE, SAFER_LEVELID_NORMALUSER, SAFER_LEVEL_OPEN, level, null)) {
    throw new Error(`SaferCreateLevel failed: ${lastError()}`)
  }
  try {
    if (!computeToken(level[0], null, token, 0, null)) throw new Error(`SaferComputeTokenFromLevel failed: ${lastError()}`)
    const TokenIntegrityLevel = 25
    const SE_GROUP_INTEGRITY = 0x20
    if (!sidFromString('S-1-16-8192', mediumSid)) throw new Error(`ConvertStringSidToSidW failed: ${lastError()}`)
    if (!setTokenInfo(token[0], TokenIntegrityLevel, { sid: mediumSid[0], attributes: SE_GROUP_INTEGRITY }, labelSize + sidSize(mediumSid[0]))) {
      throw new Error(`SetTokenInformation failed: ${lastError()}`)
    }
    const flags = CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT
    if (!createProcess(token[0], null, commandLine, null, null, 0, flags, environment, null, { cb: startupSize }, child)) {
      throw new Error(`CreateProcessAsUserW failed: ${lastError()}`)
    }
    const result = await new Promise<number>((resolve, reject) => {
      wait.async(child.process, 30000, (error: Error | null, outcome: number) => error ? reject(error) : resolve(outcome))
    })
    if (result === 258) {
      terminate(child.process, 1)
      throw new Error('Codex daemon launcher timed out')
    }
    if (result !== 0) throw new Error(`Codex daemon launcher wait failed (${result})`)
    const status = [0]
    if (!exitCode(child.process, status)) throw new Error(`GetExitCodeProcess failed: ${lastError()}`)
    if (status[0] !== 0) throw new DaemonCommandExit(status[0])
  } finally {
    if (child.thread) close(child.thread)
    if (child.process) close(child.process)
    if (token[0]) close(token[0])
    if (mediumSid[0]) free(mediumSid[0])
    closeLevel(level[0])
  }
}
