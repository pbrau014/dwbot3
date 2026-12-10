[CmdletBinding()]
param(
  [string]$DistPath = '',
  [switch]$NoOpen
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($DistPath)) { $DistPath = Join-Path $PSScriptRoot '..\dist' }
$distRoot = [IO.Path]::GetFullPath($DistPath)
if (-not (Test-Path -LiteralPath $distRoot -PathType Container)) {
  throw "Release folder is missing: $distRoot"
}

function Read-ZipTextEntry([object]$Archive, [string]$EntryName) {
  $normalizedName = $EntryName.Replace('\','/').TrimStart('/')
  $matches = @($Archive.Entries | Where-Object {
    ([string]$_.FullName).Replace('\','/').TrimStart('/') -eq $normalizedName
  })
  if ($matches.Count -eq 0) { throw "Portable ZIP is missing required entry: $EntryName" }
  if ($matches.Count -gt 1) { throw "Portable ZIP contains an ambiguous duplicate entry: $EntryName" }
  $entry = $matches[0]
  $stream = $entry.Open()
  try {
    $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::UTF8, $true)
    try { return $reader.ReadToEnd() }
    finally { $reader.Dispose() }
  } finally { $stream.Dispose() }
}

$portable = Get-ChildItem -LiteralPath $distRoot -Filter 'DWBOT-Portable-*.zip' -File |
  Sort-Object LastWriteTimeUtc -Descending |
  Select-Object -First 1
if (-not $portable) {
  throw "No Track 2 portable ZIP was found in $distRoot. Build it before preparing the VM test."
}

$checksumPath = $portable.FullName + '.sha256'
if (-not (Test-Path -LiteralPath $checksumPath -PathType Leaf)) {
  throw "Portable ZIP checksum sidecar is missing: $checksumPath"
}
$checksumLine = (Get-Content -LiteralPath $checksumPath -Raw).Trim()
if ($checksumLine -notmatch '^([A-Fa-f0-9]{64})\s+\*?(.+)$') {
  throw "Portable ZIP checksum sidecar has an invalid format: $checksumPath"
}
if ($Matches[2].Trim() -ne $portable.Name) {
  throw "Portable ZIP checksum sidecar names a different file: $checksumPath"
}
$expectedHash = $Matches[1].ToLowerInvariant()
$actualHash = (Get-FileHash -LiteralPath $portable.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualHash -ne $expectedHash) {
  throw "Portable ZIP SHA-256 does not match its sidecar: $($portable.Name)"
}

$buildInfoPath = Join-Path $distRoot 'BUILD_INFO.json'
if (-not (Test-Path -LiteralPath $buildInfoPath -PathType Leaf)) {
  throw "Build provenance file is missing: $buildInfoPath. Rebuild the portable ZIP."
}
$buildInfo = Get-Content -LiteralPath $buildInfoPath -Raw | ConvertFrom-Json
if ($buildInfo.packageFile -ne $portable.Name -or
    ([string]$buildInfo.packageSha256).ToLowerInvariant() -ne $actualHash -or
    [string]$buildInfo.sourceCommit -notmatch '^[a-fA-F0-9]{40,64}$' -or
    $buildInfo.sourceTreeClean -ne $true) {
  throw 'dist\BUILD_INFO.json does not match the latest portable ZIP and its clean source revision.'
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($portable.FullName)
try {
  $portableManifest = Read-ZipTextEntry $archive 'PORTABLE-MANIFEST.json' | ConvertFrom-Json
  $archivedBuildInfo = Read-ZipTextEntry $archive 'BUILD_INFO.json' | ConvertFrom-Json
  [void](Read-ZipTextEntry $archive 'HOW_TO_RUN.md')
  $stageManifest = Read-ZipTextEntry $archive 'app/application-stage-manifest.json' | ConvertFrom-Json
  if (-not $archive.GetEntry('dev-signing.cer')) {
    throw 'Portable ZIP is missing the public development certificate file.'
  }
  if ($archive.Entries | Where-Object { $_.FullName -match '(?i)(^|/)secrets?/|\.(pfx|p12|key)$' }) {
    throw 'Portable ZIP contains private signing material; it is not safe to stage for VM testing.'
  }
  if ($portableManifest.packageKind -ne 'portable-development-zip' -or
      $portableManifest.signingChannel -ne 'local-development' -or
      $portableManifest.productionQualified -ne $false) {
    throw 'The latest portable ZIP is not identified as a development-only Track 2 package.'
  }
  if ($archivedBuildInfo.version -ne $buildInfo.version -or
      $archivedBuildInfo.sourceCommit -ne $buildInfo.sourceCommit -or
      $archivedBuildInfo.packageFile -ne $portable.Name -or
      $archivedBuildInfo.builtAtUtc -ne $buildInfo.builtAtUtc) {
    throw 'BUILD_INFO.json inside the ZIP does not match dist\BUILD_INFO.json.'
  }
  if ($stageManifest.sourceRevision.commitId -ne $buildInfo.sourceCommit -or
      $stageManifest.sourceRevision.worktreeDirty -ne $false) {
    throw 'The ZIP application stage does not match the clean source revision in BUILD_INFO.json.'
  }
} finally {
  $archive.Dispose()
}

Write-Output ("Track 2 ZIP integrity checks passed: {0}" -f $portable.Name)
Write-Output ("SHA-256: {0}" -f $actualHash)
Write-Output ("Package type: {0}; production qualified: {1}; Smart App Control tested: {2}" -f $portableManifest.signingChannel,$portableManifest.productionQualified,$portableManifest.smartAppControlEnforcementTested)

$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$gitCommand = Get-Command git.exe -ErrorAction SilentlyContinue
if ($gitCommand) {
  $currentCommitOutput = & $gitCommand.Source -C $projectRoot rev-parse --verify HEAD 2>$null
  $gitExitCode = $LASTEXITCODE
  $currentCommit = (@($currentCommitOutput) -join '').Trim()
  if ($gitExitCode -ne 0 -or -not $currentCommit) {
    throw 'Could not determine the current Git revision to verify the portable ZIP.'
  }
  if ($currentCommit -ne [string]$buildInfo.sourceCommit) {
    throw ("Portable ZIP source {0} does not match current HEAD {1}. Rebuild before VM testing." -f $buildInfo.sourceCommit,$currentCommit)
  }
  $worktreeStatusOutput = & $gitCommand.Source -C $projectRoot status --porcelain --untracked-files=normal 2>$null
  $gitExitCode = $LASTEXITCODE
  $worktreeStatus = (@($worktreeStatusOutput) -join "`n").Trim()
  if ($gitExitCode -ne 0) { throw 'Could not verify that the current Git worktree is clean.' }
  if ($worktreeStatus) {
    throw 'The Git worktree has uncommitted changes; the portable ZIP cannot be confirmed as the current build.'
  }
} else {
  throw 'Git is required to verify the portable ZIP source revision.'
}

$installerCandidates = @(Get-ChildItem -LiteralPath $distRoot -File | Where-Object {
  $_.Name -match '^DWBOT-Setup-.+\.(exe|msi|msix)$'
} | Sort-Object LastWriteTimeUtc -Descending)
if ($installerCandidates.Count -eq 0) {
  Write-Warning 'No Track 1 installer was found in dist. Track 1 has not been built.'
} else {
  $installer = $installerCandidates[0]
  $installerReady = $false
  $installerManifestPath = $installer.FullName + '.manifest.json'
  if ($installer.Extension -ieq '.exe' -and (Test-Path -LiteralPath $installerManifestPath -PathType Leaf)) {
    try {
      $installerManifest = Get-Content -LiteralPath $installerManifestPath -Raw | ConvertFrom-Json
      $installerHash = (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
      $signature = Get-AuthenticodeSignature -LiteralPath $installer.FullName -ErrorAction Stop
      $installerReady = $installerManifest.signed -eq $true -and
        $installerManifest.packageKind -eq 'signed-release-candidate' -and
        ([string]$installerManifest.installerSha256).ToLowerInvariant() -eq $installerHash -and
        $signature.Status -eq 'Valid' -and
        $null -ne $signature.TimeStamperCertificate -and
        $signature.SignerCertificate.Subject -notmatch 'DWBOT Local Development Code Signing'
      if ($installerReady) {
        Write-Output ("Track 1 signature checks passed for {0}; signer: {1}" -f $installer.Name,$signature.SignerCertificate.Subject)
        Write-Warning 'Confirm that the signer is the approved SignPath Foundation publisher before treating this as a Track 1 artifact.'
      }
    } catch {
      Write-Warning ("Could not validate the Track 1 installer metadata/signature: {0}" -f $_.Exception.Message)
    }
  }
  if (-not $installerReady) {
    Write-Warning ("Track 1 installer candidate is present but is not verified as a timestamped, trusted release: {0}" -f $installer.Name)
  }
}

if (-not $NoOpen) {
  $explorer = Join-Path $env:WINDIR 'explorer.exe'
  Start-Process -FilePath $explorer -ArgumentList ('"{0}"' -f $distRoot) -ErrorAction Stop
  Write-Output ("Opened {0} for the VirtualBox read-only shared folder." -f $distRoot)
}
