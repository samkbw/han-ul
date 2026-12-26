import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

// The Codex Windows daemon locks the first byte of each *.pid.lock file.
const recover = String.raw`
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:HANUL_RECOVERY_HOME 'app-server-daemon'
if (!(Test-Path -LiteralPath $dir -PathType Container)) { exit 0 }

function Repair-PidRecords {
$package = Join-Path $env:HANUL_RECOVERY_HOME 'packages\app-server-daemon'
$current = @(Get-ChildItem -LiteralPath $package -Force -ErrorAction SilentlyContinue | Where-Object Name -eq 'current').Count -ne 0
$managedFiles = @('daemon.pid','daemon-updater.pid','daemon.stderr.log','daemon-updater.stderr.log')
$managed = $current -or @($managedFiles | Where-Object { Test-Path -LiteralPath (Join-Path $dir $_) }).Count -ne 0
$names = if ($managed) { 'daemon.pid','daemon-updater.pid' } else { 'app-server.pid','app-server-updater.pid' }
$records = foreach ($name in $names) {
  $file = Join-Path $dir $name
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) { continue }
  $raw = [IO.File]::ReadAllText($file)
  try {
    $entry = $raw | ConvertFrom-Json
    $number = [uint32]$entry.pid
    $start = [int64]$entry.processStartTime
    if ($number -eq 0 -or $start -le 0) { continue }
  } catch { continue }
  [pscustomobject]@{ Name=$name; File=$file; Raw=$raw; Number=$number; Start=$start }
}
if (!$records) { return }
$filter = ($records | ForEach-Object { 'ProcessId=' + $_.Number }) -join ' OR '
$live = @(Get-CimInstance Win32_Process -Filter $filter)
$boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToFileTimeUtc()
$knownPids = [Diagnostics.Process]::GetProcesses()
try { $numbers = @($knownPids | ForEach-Object Id) } finally { $knownPids | ForEach-Object { $_.Dispose() } }
foreach ($record in $records) {
  $processInfo = $live | Where-Object ProcessId -eq $record.Number | Select-Object -First 1
  $stale = $record.Start -lt ($boot - 10000000)
  if ($processInfo -and $processInfo.CreationDate) {
    $stale = [Math]::Abs($processInfo.CreationDate.ToFileTimeUtc() - $record.Start) -gt 10000000
  } elseif (!$processInfo -and $record.Number -notin $numbers) {
    $stale = $true
  }
  if (!$stale) { continue }
  $lock = $null
  try {
    $lock = [IO.File]::Open($record.File + '.lock', 'OpenOrCreate', 'ReadWrite', 'ReadWrite')
    $lock.Lock(0, 1)
    if ((Test-Path -LiteralPath $record.File) -and [IO.File]::ReadAllText($record.File) -ceq $record.Raw) {
      [IO.File]::Delete($record.File)
      Write-Output $record.Name
    }
  } catch [IO.IOException] {
    # A concurrent Codex operation can own the lock. Let Codex handle it.
  } finally { if ($lock) { $lock.Dispose() } }
}
}

$operation = [IO.File]::Open((Join-Path $dir 'daemon.lock'), 'OpenOrCreate', 'ReadWrite', 'ReadWrite')
try {
  try { $operation.Lock(0, 1) } catch [IO.IOException] { exit 0 }
  Repair-PidRecords
} finally { $operation.Dispose() }
`

export async function recoverStaleWindowsDaemonPids(home: string): Promise<string[]> {
  const powerShell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout } = await exec(powerShell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(recover, 'utf16le').toString('base64')], {
    env: { ...process.env, HANUL_RECOVERY_HOME: home }, windowsHide: true, timeout: 8000
  })
  return stdout.split(/\r?\n/).filter(name => /^(daemon|app-server)(-updater)?\.pid$/.test(name))
}
