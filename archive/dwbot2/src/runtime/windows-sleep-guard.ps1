param(
  [Parameter(Mandatory=$true)][ValidateRange(1,2147483647)][int]$ParentProcessId,
  [Parameter(Mandatory=$true)][ValidateRange(1,3155378975999999999)][long]$ParentStartUtcTicks
)

$ErrorActionPreference = 'Stop'
$source = @'
using System.Runtime.InteropServices;
public static class DWBOTPowerRequest {
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint SetThreadExecutionState(uint flags);
}
'@
try { Add-Type -TypeDefinition $source -ErrorAction Stop } catch { exit 2 }
$continuous = [uint32]2147483648
$systemRequired = [uint32]1
if ([DWBOTPowerRequest]::SetThreadExecutionState($continuous -bor $systemRequired) -eq 0) { exit 3 }
try {
  while ($true) {
    Start-Sleep -Seconds 15
    $parent = Get-Process -Id $ParentProcessId -ErrorAction SilentlyContinue
    if (-not $parent -or $parent.ProcessName -ne 'node') { break }
    $actualTicks = $parent.StartTime.ToUniversalTime().Ticks
    if ([Math]::Abs([double]($actualTicks - $ParentStartUtcTicks)) -gt 100000000) { break }
    if ([DWBOTPowerRequest]::SetThreadExecutionState($continuous -bor $systemRequired) -eq 0) { break }
  }
} finally {
  [void][DWBOTPowerRequest]::SetThreadExecutionState($continuous)
}
