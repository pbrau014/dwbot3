function Test-DwbotTemporaryLaunchPath {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory=$true)][string]$ApplicationRoot,
    [Parameter(Mandatory=$true)][string]$TemporaryRoot
  )

  try {
    $applicationPath = [IO.Path]::GetFullPath($ApplicationRoot).TrimEnd('\','/')
    $temporaryPath = [IO.Path]::GetFullPath($TemporaryRoot).TrimEnd('\','/')
    if ([string]::IsNullOrWhiteSpace($applicationPath) -or [string]::IsNullOrWhiteSpace($temporaryPath)) { return $false }
    if ($applicationPath.Equals($temporaryPath,[StringComparison]::OrdinalIgnoreCase)) { return $true }
    $temporaryPrefix = $temporaryPath + [IO.Path]::DirectorySeparatorChar
    $applicationPrefix = $applicationPath + [IO.Path]::DirectorySeparatorChar
    return $applicationPrefix.StartsWith($temporaryPrefix,[StringComparison]::OrdinalIgnoreCase)
  } catch {
    return $false
  }
}
