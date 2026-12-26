param(
    [Parameter(Mandatory = $true)][string]$Executable,
    [string]$PreviousExecutable,
    [string]$UpdateExitFile,
    [switch]$MigrateMachineInstall,
    [string]$InstallKey,
    [string]$UninstallKey
)

$ErrorActionPreference = 'Stop'
$timer = [Diagnostics.Stopwatch]::StartNew()
try {
    if ($MigrateMachineInstall) {
        # Read the same 64-bit machine registry as the x64 NSIS installer.
        $hklm = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
        $install = $hklm.OpenSubKey($InstallKey)
        $uninstall = $hklm.OpenSubKey($UninstallKey)
        if (!$install -or !$uninstall -or $install.GetValue('HanulInstallScope') -eq 'all') {
            throw 'Legacy machine installation registration changed'
        }
        $oldDir = $install.GetValue('InstallLocation')
        $command = $uninstall.GetValue('UninstallString')
        $expected = Join-Path $oldDir 'Uninstall Han-ul.exe'
        if ($command -ne ('"{0}" /allusers' -f $expected) -or !(Test-Path -LiteralPath $expected -PathType Leaf)) {
            throw 'Legacy machine uninstaller registration is invalid'
        }
        $install.Dispose()
        $uninstall.Dispose()
        $hklm.Dispose()
        # Wait for the updater's initiating process before invoking the elevated
        # uninstaller, which performs the exclusive-write checks under elevation.
        if ($UpdateExitFile -and (Test-Path -LiteralPath $UpdateExitFile -PathType Leaf)) {
            $updatePid = [int](Get-Content -LiteralPath $UpdateExitFile -Raw)
            $initiatorInfo = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $updatePid"
            if ($initiatorInfo -and $initiatorInfo.ExecutablePath -eq (Join-Path $oldDir 'Han-ul.exe')) {
                $initiator = Get-Process -Id $updatePid -ErrorAction SilentlyContinue
                if ($initiator) { $initiator.WaitForExit() }
            }
            Remove-Item -LiteralPath $UpdateExitFile
        }
        Write-Output "legacy initiator wait complete: $($timer.ElapsedMilliseconds)ms"
        # The normal uninstaller removes shortcuts and associations. Old builds do
        # not enable DELETE_APP_DATA_ON_UNINSTALL. No delete-app-data flag is passed.
        # Run the copy outside the installation directory, as electron-builder does.
        $temporaryUninstaller = Join-Path $PSScriptRoot 'old-uninstaller.exe'
        Copy-Item -LiteralPath $expected -Destination $temporaryUninstaller
        Write-Output "legacy uninstaller elevation requested: $($timer.ElapsedMilliseconds)ms"
        $process = Start-Process -FilePath $temporaryUninstaller -ArgumentList "/allusers /S /KEEP_APP_DATA _?=$oldDir" -WorkingDirectory $PSScriptRoot -Verb RunAs -PassThru -Wait
        Write-Output "legacy uninstaller finished: $($timer.ElapsedMilliseconds)ms, exit=$($process.ExitCode)"
        if (Test-Path -LiteralPath $oldDir) {
            Write-Output 'legacy installation directory removal failed'
        } else {
            Write-Output 'legacy installation directory removal complete'
        }
        if ($process.ExitCode -ne 0 -or (Test-Path -LiteralPath (Join-Path $oldDir 'Han-ul.exe'))) {
            exit 14
        }
        exit 0
    }
    $targets = @($Executable, $PreviousExecutable) |
        Where-Object { $_ } |
        ForEach-Object { [IO.Path]::GetFullPath($_) } |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
        Select-Object -Unique
    if (!$targets) { exit 0 }
    Write-Output "targets checked: $($timer.ElapsedMilliseconds)ms"

    # quitAndInstall starts NSIS before Electron finishes its normal shutdown.
    # Wait for the initiating process only, then perform the existing lock checks.
    if ($UpdateExitFile -and (Test-Path -LiteralPath $UpdateExitFile -PathType Leaf)) {
        $updatePid = [int](Get-Content -LiteralPath $UpdateExitFile -Raw)
        $initiatorInfo = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $updatePid"
        Write-Output "initiator lookup complete: $($timer.ElapsedMilliseconds)ms"
        if ($initiatorInfo -and $targets -contains $initiatorInfo.ExecutablePath) {
            $initiator = Get-Process -Id $updatePid -ErrorAction SilentlyContinue
            if ($initiator) { $initiator.WaitForExit() }
        }
        Remove-Item -LiteralPath $UpdateExitFile
    }
    Write-Output "initiator wait complete: $($timer.ElapsedMilliseconds)ms"

    $processes = @()
    if (Get-Process -Name Han-ul -ErrorAction SilentlyContinue) {
        $processes = @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'Han-ul.exe'" |
            Where-Object { $_.ExecutablePath -and $targets -contains $_.ExecutablePath })
    }
    Write-Output "process scan complete: $($timer.ElapsedMilliseconds)ms"
    $connector = '(^|[\\/"])hanul-mcp\.cjs(?="|\s|$)'
    if ($processes | Where-Object { $_.CommandLine -and $_.CommandLine -notmatch $connector -and $_.CommandLine -notmatch '\s--type=' }) {
        exit 10
    }
    if ($processes | Where-Object { $_.CommandLine -match $connector }) {
        exit 11
    }
    if ($processes.Count) { exit 12 }

    foreach ($target in $targets) {
        try {
            $file = [IO.File]::Open($target, [IO.FileMode]::Open, [IO.FileAccess]::Write, [IO.FileShare]::None)
            $file.Dispose()
        } catch [IO.IOException] {
            $code = $_.Exception.HResult -band 0xFFFF
            if ($code -eq 32 -or $code -eq 33 -or $code -eq 1224) { exit 12 }
            throw
        }
    }
    Write-Output "file lock check complete: $($timer.ElapsedMilliseconds)ms"
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 13
} finally {
    Write-Output "preflight script finished: $($timer.ElapsedMilliseconds)ms"
}
