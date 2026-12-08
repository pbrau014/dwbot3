param(
  [string]$GatewayUrl,
  [Parameter(Mandatory = $true)][string]$EventCode,
  [string]$DisplayName,
  [Parameter(Mandatory = $true)][string]$PackageName,
  [string]$SnapshotPublicKeyPem,
  [string]$SnapshotKeyId,
  [string]$InitialSnapshotPath,
  [string]$OutputRoot,
  [string]$RuntimeRoot
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$distRoot = [System.IO.Path]::GetFullPath((Join-Path $projectRoot 'packaging\windows\dist'))
$runtimeRoot = if ($RuntimeRoot) { [System.IO.Path]::GetFullPath($RuntimeRoot) } else { Join-Path $distRoot 'node-runtime' }
$outputRoot = if ($OutputRoot) { [System.IO.Path]::GetFullPath($OutputRoot) } else { $distRoot }
$null = New-Item -ItemType Directory -Path $outputRoot -Force
$builder = Join-Path $projectRoot 'scripts\participant-viewer-package.js'
$node = Join-Path $runtimeRoot 'node.exe'
if ($PackageName -notmatch '^participant-viewer-[A-Za-z0-9._-]+$') { throw 'PackageName must use participant-viewer- followed by letters, digits, dots, underscores, or hyphens.' }
if (-not (Test-Path -LiteralPath $node -PathType Leaf)) { throw 'The pinned local Node runtime is missing.' }
$nodeManifest = Join-Path $runtimeRoot 'dwbot-node-runtime-manifest.json'
if (-not (Test-Path -LiteralPath $nodeManifest -PathType Leaf)) { throw 'The pinned local Node runtime manifest is missing.' }
$stagePath = Join-Path $outputRoot $PackageName
$archivePath = Join-Path $outputRoot ($PackageName + '.zip')
$sidecarPath = $archivePath + '.sha256'
if (Test-Path -LiteralPath $stagePath) { throw 'The participant package staging folder already exists; it will not be overwritten.' }
if (Test-Path -LiteralPath $archivePath) { throw 'The participant package archive already exists; it will not be overwritten.' }
if (Test-Path -LiteralPath $sidecarPath) { throw 'The participant package checksum sidecar already exists; it will not be overwritten.' }

function Get-Sha256ForFile([string]$FilePath) {
  $fileStream = [System.IO.File]::OpenRead($FilePath)
  try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return [System.BitConverter]::ToString($sha.ComputeHash($fileStream)).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
  } finally { $fileStream.Dispose() }
}
try {
  $builderArgs = @('--event-code', $EventCode, '--output', $PackageName, '--output-root', $outputRoot, '--runtime-root', $runtimeRoot)
  if ($DisplayName) { $builderArgs += @('--display-name', $DisplayName) }
  if ($GatewayUrl) { $builderArgs += @('--gateway-url', $GatewayUrl) }
  if ($SnapshotPublicKeyPem -or $SnapshotKeyId) {
    if (-not $SnapshotPublicKeyPem -or $SnapshotKeyId -notmatch '^[a-f0-9]{24}$') { throw 'Signed-update public key and key ID must be supplied together.' }
    $builderArgs += @('--snapshot-public-key-pem', $SnapshotPublicKeyPem, '--snapshot-key-id', $SnapshotKeyId)
  }
  if ($InitialSnapshotPath) { $builderArgs += @('--initial-snapshot-path', $InitialSnapshotPath) }
  & $node $builder @builderArgs
  if ($LASTEXITCODE -ne 0) { throw 'Participant package staging failed.' }
  Compress-Archive -Path (Join-Path $stagePath '*') -DestinationPath $archivePath -CompressionLevel Optimal
  $hash = Get-Sha256ForFile $archivePath
  Set-Content -LiteralPath $sidecarPath -Value ($hash + '  ' + [System.IO.Path]::GetFileName($archivePath)) -Encoding ascii
  & (Join-Path $PSScriptRoot 'verify-participant-viewer-package.ps1') -StagePath $stagePath -ArchivePath $archivePath | Out-Null
  Write-Output "Participant viewer archive: $archivePath"
  Write-Output "SHA-256: $hash"
  Write-Output 'One-use invitation code and all owner credentials are excluded; send a code separately only when the package uses the owner-local read-only gateway.'
  Write-Output "Reviewable staging folder: $stagePath"
} catch {
  $buildFailure = $_
  if (Test-Path -LiteralPath $archivePath) { Remove-Item -LiteralPath $archivePath -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $sidecarPath) { Remove-Item -LiteralPath $sidecarPath -Force -ErrorAction SilentlyContinue }
  $resolvedStage = [System.IO.Path]::GetFullPath($stagePath)
  if ((Split-Path -Parent $resolvedStage) -eq $outputRoot -and (Split-Path -Leaf $resolvedStage) -ceq $PackageName -and (Test-Path -LiteralPath $resolvedStage -PathType Container)) {
    Remove-Item -LiteralPath $resolvedStage -Recurse -Force -ErrorAction SilentlyContinue
  }
  throw $buildFailure
}
