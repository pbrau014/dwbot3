param(
  [Parameter(Mandatory = $true)][string]$StagePath,
  [Parameter(Mandatory = $true)][string]$ArchivePath
)

$ErrorActionPreference = 'Stop'
$stageRoot = [System.IO.Path]::GetFullPath((Resolve-Path -LiteralPath $StagePath).Path)
$archive = [System.IO.Path]::GetFullPath((Resolve-Path -LiteralPath $ArchivePath).Path)
$manifestPath = Join-Path $stageRoot 'participant-package-manifest.json'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw 'Participant package manifest is missing.' }
if (-not (Test-Path -LiteralPath ($archive + '.sha256') -PathType Leaf)) { throw 'Participant archive SHA-256 sidecar is missing.' }

$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if ($manifest.schemaVersion -ne 1 -or $manifest.packageKind -ne 'dwbot-participant-viewer' -or -not ($manifest.files -is [array])) {
  throw 'Participant package manifest has an unsupported shape.'
}
if ($manifest.files.Count -gt 500) { throw 'Participant package manifest exceeds the supported file count.' }

$expected = [System.Collections.Generic.Dictionary[string, object]]::new([System.StringComparer]::Ordinal)
$caseInsensitivePaths = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
$expectedTotal = [long]0
foreach ($file in $manifest.files) {
  if (-not ($file.path -is [string]) -or $file.path -notmatch '^[A-Za-z0-9._/-]+$' -or $file.path.StartsWith('/') -or $file.path.Contains('\\') -or
      @($file.path.Split('/')) -contains '..' -or @($file.path.Split('/')) -contains '.' -or $file.path -eq 'participant-package-manifest.json' -or
      -not ($file.bytes -is [long] -or $file.bytes -is [int] -or $file.bytes -is [double]) -or $file.bytes -lt 0 -or
      $file.sha256 -notmatch '^[a-f0-9]{64}$' -or -not $caseInsensitivePaths.Add($file.path)) {
    throw 'Participant package manifest contains an invalid or duplicate file entry.'
  }
  $expected[$file.path] = $file
  $expectedTotal += [long]$file.bytes
}
if ($expectedTotal -gt 536870912) { throw 'Participant package exceeds the supported uncompressed size.' }

function Get-Sha256ForFile([string]$FilePath) {
  $fileStream = [System.IO.File]::OpenRead($FilePath)
  try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return [System.BitConverter]::ToString($sha.ComputeHash($fileStream)).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
  } finally { $fileStream.Dispose() }
}

$rootItem=Get-Item -LiteralPath $stageRoot -Force
for ($parent=$rootItem; $null -ne $parent; $parent=$parent.Parent) {
  if (($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Participant stage may not use linked directories.' }
}
foreach ($item in Get-ChildItem -LiteralPath $stageRoot -Recurse -Force) {
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Participant stage may not contain linked files or directories.' }
}
$actualStage = [System.Collections.Generic.List[string]]::new()
$stagePrefix = $stageRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
foreach ($item in Get-ChildItem -LiteralPath $stageRoot -File -Recurse -Force) {
  $relative = $item.FullName.Substring($stagePrefix.Length).Replace('\', '/')
  if ($relative -ne 'participant-package-manifest.json') { $actualStage.Add($relative) }
}
if ($actualStage.Count -ne $expected.Count) { throw 'Staged package file set does not match its manifest.' }
foreach ($relative in $expected.Keys) {
  if (-not ($actualStage -ccontains $relative)) { throw "Staged package file is missing or unexpected: $relative" }
  $filePath = Join-Path $stageRoot ($relative.Replace('/', [System.IO.Path]::DirectorySeparatorChar))
  $item = Get-Item -LiteralPath $filePath
  $entry = $expected[$relative]
  $hash = Get-Sha256ForFile $filePath
  if ($item.Length -ne [long]$entry.bytes -or $hash -cne $entry.sha256) { throw "Staged file hash or length does not match its manifest entry: $relative" }
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($archive)
try {
  $archiveFiles = @($zip.Entries | Where-Object { -not $_.FullName.Replace('\', '/').EndsWith('/') })
  if ($archiveFiles.Count -ne ($expected.Count + 1)) { throw 'Archive file set does not match the package manifest.' }
  $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
  foreach ($entry in $archiveFiles) {
    $relative = $entry.FullName.Replace('\', '/')
    if ($relative.Contains('\\') -or $relative.StartsWith('/') -or @($relative.Split('/')) -contains '..' -or -not $seen.Add($relative)) {
      throw 'Archive contains an unsafe or duplicate path.'
    }
    if ($relative -ceq 'participant-package-manifest.json') {
      $expectedEntry=[pscustomobject]@{bytes=(Get-Item -LiteralPath $manifestPath).Length;sha256=(Get-Sha256ForFile $manifestPath)}
    } else {
      if (-not $expected.ContainsKey($relative)) { throw "Archive contains a file not listed in the manifest: $relative" }
      $expectedEntry = $expected[$relative]
    }
    if ($entry.Length -ne [long]$expectedEntry.bytes) { throw "Archive entry length does not match its manifest: $relative" }
    $stream = $entry.Open()
    try {
      $sha = [System.Security.Cryptography.SHA256]::Create()
      try { $actualHash = [System.BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
      finally { $sha.Dispose() }
    } finally { $stream.Dispose() }
    if ($actualHash -cne $expectedEntry.sha256) { throw "Archive entry hash does not match its manifest: $relative" }
  }
  if (-not $seen.Contains('participant-package-manifest.json')) { throw 'Archive does not contain its package manifest.' }
} finally {
  $zip.Dispose()
}

$sidecar = (Get-Content -LiteralPath ($archive + '.sha256') -Raw).Trim()
$sidecarMatch = [regex]::Match($sidecar, '^([a-fA-F0-9]{64})  ([^\r\n]+)$')
if (-not $sidecarMatch.Success -or $sidecarMatch.Groups[2].Value -cne [System.IO.Path]::GetFileName($archive)) {
  throw 'Participant archive SHA-256 sidecar is malformed.'
}
$archiveHash = Get-Sha256ForFile $archive
if ($sidecarMatch.Groups[1].Value.ToLowerInvariant() -cne $archiveHash) { throw 'Participant archive hash does not match its SHA-256 sidecar.' }

Write-Output "Participant package verified: $($expected.Count) files; staged hashes, archive entries, and SHA-256 sidecar match."
