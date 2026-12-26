param([string]$OutputFile, [string]$StopFile)
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class ConsoleWindows {
  public delegate bool Callback(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Callback cb, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int count);
  public static string Title(long h) { var s = new StringBuilder(1024); GetWindowText(new IntPtr(h),s,1024); return s.ToString(); }
  public static Dictionary<long,uint> Visible() {
    var result = new Dictionary<long,uint>();
    EnumWindows((h,p) => { uint pid; GetWindowThreadProcessId(h,out pid); if(IsWindowVisible(h)) result[h.ToInt64()] = pid; return true; }, IntPtr.Zero);
    return result;
  }
}
'@
$seen = @{}
$cache = @{}
foreach ($entry in [ConsoleWindows]::Visible().GetEnumerator()) { $seen["$($entry.Key):$($entry.Value)"] = $true }
$nextRefresh = [datetime]::MinValue
Set-Content -LiteralPath "$OutputFile.ready" -Value 'ready'
while (!(Test-Path -LiteralPath $StopFile)) {
  if ([datetime]::UtcNow -gt $nextRefresh) {
    Get-CimInstance Win32_Process | ForEach-Object { $cache[[uint32]$_.ProcessId] = @{ id=$_.ProcessId; parent=$_.ParentProcessId; name=$_.Name; created=$_.CreationDate.ToUniversalTime().ToString("o") } }
    $nextRefresh = [datetime]::UtcNow.AddMilliseconds(500)
  }
  foreach ($entry in [ConsoleWindows]::Visible().GetEnumerator()) {
    $proc = $cache[$entry.Value]
    if (!$proc -or $proc.name -notmatch '^(conhost|cmd|powershell|pwsh|WindowsTerminal|OpenConsole)\.exe$') { continue }
    $key = "$($entry.Key):$($entry.Value)"
    if ($seen.ContainsKey($key)) { continue }
    $seen[$key] = $true
    $chain = @($proc)
    $ancestor = $proc
    for ($i=0; $i -lt 12; $i++) {
      $ancestor = $cache[[uint32]$ancestor.parent]
      if (!$ancestor) { break }
      $chain += $ancestor
    }
    @{time=[datetime]::UtcNow.ToString('o'); window=$entry.Key; title=[ConsoleWindows]::Title($entry.Key); chain=$chain; processes=@($cache.Values)} | ConvertTo-Json -Depth 5 -Compress | Add-Content -LiteralPath $OutputFile
  }
  Start-Sleep -Milliseconds 20
}
