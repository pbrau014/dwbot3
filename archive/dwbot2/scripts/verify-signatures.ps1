param(
  [string]$InstallerPath = '',
  [Parameter(Mandatory=$true)][string]$InstalledDirectory,
  [switch]$StageOnly,
  [switch]$AllowLocalDevelopmentSigning,
  [string]$SignToolPath = '',
  [string]$ReleaseManifestPath = '',
  [string]$TimestampUrl = 'http://timestamp.digicert.com'
)

$ErrorActionPreference = 'Stop'
$installer = if ($InstallerPath) { [IO.Path]::GetFullPath($InstallerPath) } else { '' }
$installedRoot = [IO.Path]::GetFullPath($InstalledDirectory)
if (-not $StageOnly -and [string]::IsNullOrWhiteSpace($installer)) { throw 'InstallerPath is required unless -StageOnly is selected.' }
if (-not $StageOnly -and -not (Test-Path -LiteralPath $installer -PathType Leaf)) { throw "Installer not found: $installer" }
if (-not (Test-Path -LiteralPath $installedRoot -PathType Container)) { throw "Installed directory not found: $installedRoot" }
if ([string]::IsNullOrWhiteSpace($SignToolPath)) {
  $command = Get-Command signtool.exe -ErrorAction SilentlyContinue
  if ($command) { $SignToolPath = $command.Source }
}
if ([string]::IsNullOrWhiteSpace($SignToolPath) -or -not (Test-Path -LiteralPath $SignToolPath -PathType Leaf)) { throw 'signtool.exe was not found. Install the Windows SDK signing tools or pass -SignToolPath.' }
$signtool = [IO.Path]::GetFullPath($SignToolPath)
$failures = New-Object 'System.Collections.Generic.List[string]'
$verified = 0

function Test-SignedTimestampedFile([string]$Path, [string]$Label) {
  $sig = Get-AuthenticodeSignature -LiteralPath $Path
  if ($sig.Status -ne 'Valid') { $script:failures.Add("$Label has no valid trusted Authenticode chain ($($sig.Status))."); return }
  if ($script:AllowLocalDevelopmentSigning) {
    $isLocalDevelopmentSignature = $sig.SignerCertificate.Subject -eq 'CN=DWBOT Local Development Code Signing' -and $sig.SignerCertificate.Subject -eq $sig.SignerCertificate.Issuer
    if (-not $isLocalDevelopmentSignature -and -not $sig.TimeStamperCertificate) { $script:failures.Add("$Label has neither the local development signature nor a trusted timestamp."); return }
  } elseif (-not $sig.TimeStamperCertificate) { $script:failures.Add("$Label has no timestamp certificate."); return }
  $output = & $script:signtool verify /pa /v $Path 2>&1
  if ($LASTEXITCODE -ne 0) { $script:failures.Add("SignTool /pa verification failed for $Label`: $($output -join ' ')"); return }
  $script:verified++
}

if (-not $StageOnly) {
  Test-SignedTimestampedFile $installer 'Installer'
  $manifestFile = if ($ReleaseManifestPath) { [IO.Path]::GetFullPath($ReleaseManifestPath) } else { $installer + '.manifest.json' }
  if (Test-Path -LiteralPath $manifestFile -PathType Leaf) {
    try {
      $releaseManifest = Get-Content -LiteralPath $manifestFile -Raw | ConvertFrom-Json
      $actualHash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($actualHash -ne ([string]$releaseManifest.installerSha256).ToLowerInvariant()) { $failures.Add('Installer SHA-256 does not match its release manifest.') }
      if ($releaseManifest.signed -ne $true) { $failures.Add('Release manifest does not identify a signed installer.') }
    } catch { $failures.Add("Release manifest could not be read: $($_.Exception.Message)") }
  } else { $failures.Add("Release manifest not found: $manifestFile") }
}

$stageManifestPath = Join-Path $installedRoot 'application-stage-manifest.json'
if (-not (Test-Path -LiteralPath $stageManifestPath -PathType Leaf)) { throw 'Installed application-stage-manifest.json is required to verify packaged file hashes.' }
$stageManifest = Get-Content -LiteralPath $stageManifestPath -Raw | ConvertFrom-Json
if ($stageManifest.packageKind -ne 'windows-application-stage' -or $stageManifest.signed -ne $true) { $failures.Add('Installed stage manifest is not marked as a signed application stage.') }
if ($AllowLocalDevelopmentSigning -and ($stageManifest.signing.channel -ne 'local-development' -or $stageManifest.signing.productionQualified -ne $false)) {
  throw 'Local development verification requires a manifest explicitly marked as self-signed and not production-qualified.'
}
$manifestPaths = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
foreach ($entry in $stageManifest.files) {
  $relative = ([string]$entry.path).Replace('/','\')
  if ([IO.Path]::IsPathRooted($relative) -or $relative.Split('\') -contains '..') { $failures.Add("Unsafe installed manifest path: $relative"); continue }
  $path = [IO.Path]::GetFullPath((Join-Path $installedRoot $relative))
  if (-not $path.StartsWith($installedRoot.TrimEnd('\') + '\',[StringComparison]::OrdinalIgnoreCase)) { $failures.Add("Installed manifest path escapes the program directory: $relative"); continue }
  [void]$manifestPaths.Add($relative.Replace('\','/'))
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { $failures.Add("Installed file is missing: $relative"); continue }
  $item = Get-Item -LiteralPath $path
  if ([long]$item.Length -ne [long]$entry.bytes) { $failures.Add("Installed file length changed: $relative"); continue }
  $hash = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($hash -ne ([string]$entry.sha256).ToLowerInvariant()) { $failures.Add("Installed file hash changed: $relative"); continue }
}

$allowedInstallerFiles = @('application-stage-manifest.json','uninstall-dwbot.ps1','.dwbot-install-payload.sha256')
$expectedInstalledFiles = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
foreach ($relative in $manifestPaths) { [void]$expectedInstalledFiles.Add($relative) }
foreach ($relative in $allowedInstallerFiles) { [void]$expectedInstalledFiles.Add($relative) }
$actualInstalledFiles = @(Get-ChildItem -LiteralPath $installedRoot -Recurse -File -Force)
foreach ($file in $actualInstalledFiles) {
  $relative = $file.FullName.Substring($installedRoot.TrimEnd('\').Length + 1).Replace('\','/')
  if (-not $expectedInstalledFiles.Contains($relative)) { $failures.Add("Unexpected installed file is outside the release manifest: $relative") }
}
if ($releaseManifest -and (Test-Path -LiteralPath (Join-Path $installedRoot '.dwbot-install-payload.sha256') -PathType Leaf)) {
  $installedPayloadHash = (Get-Content -LiteralPath (Join-Path $installedRoot '.dwbot-install-payload.sha256') -Raw).Trim()
  if ($installedPayloadHash -ne ([string]$releaseManifest.payloadZipSha256).ToLowerInvariant()) { $failures.Add('Installed payload marker does not match the release manifest.') }
}

$codeExtensions = @('.exe','.dll','.pyd','.sys','.ocx','.ps1','.psm1','.psd1')
$codeFiles = @(Get-ChildItem -LiteralPath $installedRoot -Recurse -File -Force | Where-Object { $codeExtensions -contains $_.Extension.ToLowerInvariant() })
foreach ($file in $codeFiles) { Test-SignedTimestampedFile $file.FullName $file.FullName.Substring($installedRoot.TrimEnd('\').Length + 1) }
if ($failures.Count -gt 0) {
  Write-Error -ErrorAction Continue -Message ("Signature/package verification found {0} issue(s):`n- {1}" -f $failures.Count,($failures -join "`n- "))
  exit 1
}
if ($StageOnly) {
  Write-Output ("PASS: {0} staged executable/PowerShell file(s) have valid trusted Authenticode signatures; {1} manifest-listed files match SHA-256 and byte length; no unexpected files were found." -f $codeFiles.Count,$stageManifest.files.Count)
  if ($AllowLocalDevelopmentSigning) { Write-Output 'Development-only verification: local self-signed signatures are not publisher trust on other PCs and do not qualify this build for Smart App Control.' }
  Write-Output 'Ordinary files are verified by the staged application manifest hashes; no installer was included in this stage-only check.'
} else {
  Write-Output ("PASS: installer and {0} installed executable/PowerShell file(s) have valid trusted Authenticode signatures and timestamp certificates; {1} manifest-listed files match SHA-256 and byte length; no unexpected installed files were found." -f $codeFiles.Count,$stageManifest.files.Count)
  Write-Output 'Ordinary data, JSON, HTML, and other non-signable files are verified by the signed installer plus the stage-manifest hashes, not by standalone Authenticode signatures.'
}
