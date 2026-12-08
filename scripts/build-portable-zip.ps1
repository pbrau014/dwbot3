[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$StagePath,
  [string]$OutputDirectory = '',
  [Parameter(Mandatory=$true)][string]$CertificateThumbprint,
  [string]$CertificatePath = '' ,
  [string]$OutputFileName = '',
  [string]$SignToolPath = ''
)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$sourceStage = [IO.Path]::GetFullPath($StagePath)
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) { $OutputDirectory = Join-Path $projectRoot 'dist' }
$outputRoot = [IO.Path]::GetFullPath($OutputDirectory)
$manifestPath = Join-Path $sourceStage 'application-stage-manifest.json'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw 'The portable package requires an application-stage manifest.' }
if (-not $CertificatePath) { $CertificatePath = Join-Path $projectRoot 'secrets\dev-signing.cer' }
$certificateFile = [IO.Path]::GetFullPath($CertificatePath)
if (-not (Test-Path -LiteralPath $certificateFile -PathType Leaf)) { throw 'Run scripts/create-dev-cert.ps1 before building the local development ZIP.' }
$thumbprint = ($CertificateThumbprint -replace '\s','').ToUpperInvariant()
$certificate = Get-ChildItem Cert:\CurrentUser\My -ErrorAction Stop | Where-Object { $_.Thumbprint -eq $thumbprint -and $_.HasPrivateKey } | Select-Object -First 1
if (-not $certificate -or $certificate.Subject -ne 'CN=DWBOT Local Development Code Signing' -or $certificate.Subject -ne $certificate.Issuer) { throw 'The requested certificate is not the expected local self-signed DWBOT development certificate.' }
if (-not (Test-Path -LiteralPath $outputRoot -PathType Container)) { New-Item -ItemType Directory -Path $outputRoot -Force | Out-Null }
$packageManifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if ($packageManifest.packageKind -ne 'windows-application-stage' -or $packageManifest.fullInstallerBuilt -ne $false) { throw 'Input must be a staged app, not an installer or arbitrary directory.' }
$packageJson = Get-Content -LiteralPath (Join-Path $sourceStage 'package.json') -Raw | ConvertFrom-Json
$version = ([string]$packageJson.version) -replace '[^A-Za-z0-9._-]',''
if (-not $version) { throw 'The staged application version is invalid.' }
$git = Get-Command git.exe -ErrorAction SilentlyContinue
if (-not $git) { throw 'Git is required to stamp the portable build with its source revision.' }
$sourceCommitOutput = & $git.Source -C $projectRoot rev-parse --verify HEAD 2>$null
$gitExitCode = $LASTEXITCODE
$sourceCommit = (@($sourceCommitOutput) -join '').Trim()
if ($gitExitCode -ne 0 -or -not $sourceCommit -or $sourceCommit -notmatch '^[a-fA-F0-9]{40,64}$') {
  throw 'Could not determine the current Git commit for build provenance.'
}
$sourceCommit = $sourceCommit.ToLowerInvariant()
$gitStatusOutput = & $git.Source -C $projectRoot status --porcelain --untracked-files=normal 2>$null
$gitExitCode = $LASTEXITCODE
$gitStatus = (@($gitStatusOutput) -join "`n").Trim()
if ($gitExitCode -ne 0) { throw 'Could not check the source worktree status.' }
if ($gitStatus) { throw 'Refusing to build from a dirty source worktree; commit the changes and rebuild.' }
$stageCommit = ([string]$packageManifest.sourceRevision.commitId).ToLowerInvariant()
if ($stageCommit -ne $sourceCommit -or $packageManifest.sourceRevision.worktreeDirty -ne $false) {
  throw ("Application stage provenance does not match clean HEAD {0}. Rebuild the stage from the current commit." -f $sourceCommit)
}
$base = 'DWBOT-Portable-' + $version + '-local-self-signed-' + $sourceCommit.Substring(0,8)
if ([string]::IsNullOrWhiteSpace($OutputFileName)) {
  $OutputFileName = $base + '-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ') + '.zip'
}
if ($OutputFileName -notmatch '^[A-Za-z0-9._-]+\.zip$') { throw 'OutputFileName must be a simple ZIP filename without path components.' }
$zipPath = Join-Path $outputRoot $OutputFileName
if (Test-Path -LiteralPath $zipPath) { throw "Output already exists and will not be overwritten: $zipPath" }
if ([string]::IsNullOrWhiteSpace($SignToolPath)) {
  $signToolCommand = Get-Command signtool.exe -ErrorAction SilentlyContinue
  if ($signToolCommand) { $SignToolPath = $signToolCommand.Source }
}
if (-not $SignToolPath -or -not (Test-Path -LiteralPath $SignToolPath -PathType Leaf)) { throw 'signtool.exe is required; pass -SignToolPath or install the Windows SDK signing tools.' }
$tempRoot = Join-Path $outputRoot ('.portable-build-' + [guid]::NewGuid().ToString('N'))
$appRoot = Join-Path $tempRoot 'app'
$completed = $false
try {
  New-Item -ItemType Directory -Path $tempRoot | Out-Null
  New-Item -ItemType Directory -Path $appRoot | Out-Null
  Get-ChildItem -LiteralPath $sourceStage -Force | Copy-Item -Destination $appRoot -Recurse -Force
  $signer = Join-Path $PSScriptRoot 'sign-binaries.ps1'
  & $signer -StagePath $appRoot -CertificateThumbprint $thumbprint -SignToolPath $SignToolPath -LocalDevelopmentSigning
  if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw 'Local development signing failed.' }

  foreach ($document in @('HOW_TO_RUN.md', 'LICENSE', 'PRIVACY.md')) {
    $documentPath = Join-Path $projectRoot $document
    if (-not (Test-Path -LiteralPath $documentPath -PathType Leaf)) { throw "$document is required in the portable package." }
    Copy-Item -LiteralPath $documentPath -Destination (Join-Path $tempRoot $document)
  }
  Copy-Item -LiteralPath $certificateFile -Destination (Join-Path $tempRoot 'dev-signing.cer')
  $appManifest = Get-Content -LiteralPath (Join-Path $appRoot 'application-stage-manifest.json') -Raw | ConvertFrom-Json
  $builtAtUtc = [DateTime]::UtcNow.ToString('o')
  $buildInfo = [ordered]@{
    schemaVersion = 1
    version = $version
    sourceCommit = $sourceCommit
    sourceTreeClean = $true
    packageFile = $OutputFileName
    signingChannel = 'local-development'
    productionQualified = $false
    smartAppControlEnforcementTested = $false
    builtAtUtc = $builtAtUtc
  }
  [IO.File]::WriteAllText((Join-Path $tempRoot 'BUILD_INFO.json'), ($buildInfo | ConvertTo-Json -Depth 8) + "`r`n", [Text.UTF8Encoding]::new($false))
  $release = [ordered]@{
    schemaVersion = 1
    packageKind = 'portable-development-zip'
    version = $version
    signed = $true
    signingChannel = 'local-development'
    productionQualified = $false
    smartAppControlEnforcementTested = $false
    certificateThumbprint = $thumbprint
    sourceRevision = [ordered]@{ commitId = $sourceCommit; worktreeDirty = $false }
    appStageManifestSha256 = (Get-FileHash -LiteralPath (Join-Path $appRoot 'application-stage-manifest.json') -Algorithm SHA256).Hash.ToLowerInvariant()
    appFiles = $appManifest.files.Count
    builtAtUtc = $builtAtUtc
  }
  [IO.File]::WriteAllText((Join-Path $tempRoot 'PORTABLE-MANIFEST.json'), ($release | ConvertTo-Json -Depth 8) + "`r`n", [Text.UTF8Encoding]::new($false))

  & (Join-Path $PSScriptRoot 'verify-signatures.ps1') -StageOnly -AllowLocalDevelopmentSigning -InstalledDirectory $appRoot -SignToolPath $SignToolPath
  if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw 'Portable app-stage signature verification failed.' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::CreateFromDirectory($tempRoot, $zipPath, [IO.Compression.CompressionLevel]::Optimal, $false)
  $archive = [IO.Compression.ZipFile]::OpenRead($zipPath)
  try {
    $stageManifestEntry = $archive.Entries | Where-Object { ([string]$_.FullName).Replace('\','/').TrimStart('/') -eq 'app/application-stage-manifest.json' } | Select-Object -First 1
    if (-not $stageManifestEntry) { throw 'Portable ZIP does not contain the app-stage manifest.' }
    $buildInfoEntry = $archive.GetEntry('BUILD_INFO.json')
    if (-not $buildInfoEntry) { throw 'Portable ZIP does not contain BUILD_INFO.json.' }
    $buildInfoReader = [IO.StreamReader]::new($buildInfoEntry.Open(), [Text.Encoding]::UTF8, $true)
    try { $archivedBuildInfo = $buildInfoReader.ReadToEnd() | ConvertFrom-Json }
    finally { $buildInfoReader.Dispose() }
    if ($archivedBuildInfo.sourceCommit -ne $sourceCommit -or $archivedBuildInfo.version -ne $version -or $archivedBuildInfo.packageFile -ne $OutputFileName) {
      throw 'Portable ZIP BUILD_INFO.json does not match the source commit, version, and package filename.'
    }
    if ($archive.Entries | Where-Object { $_.FullName -match '(?i)\.pfx$|\.p12$|\.key$|(^|/)secrets?/' }) { throw 'Private signing material was included in the portable ZIP.' }
  } finally { $archive.Dispose() }
  $hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
  [IO.File]::WriteAllText($zipPath + '.sha256', ($hash + '  ' + (Split-Path -Leaf $zipPath) + "`r`n"), [Text.UTF8Encoding]::new($false))
  $distBuildInfo = [ordered]@{}
  foreach ($property in $buildInfo.Keys) { $distBuildInfo[$property] = $buildInfo[$property] }
  $distBuildInfo.packageSha256 = $hash
  $buildInfoPath = Join-Path $outputRoot 'BUILD_INFO.json'
  $temporaryBuildInfoPath = $buildInfoPath + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
  try {
    [IO.File]::WriteAllText($temporaryBuildInfoPath, ($distBuildInfo | ConvertTo-Json -Depth 8) + "`r`n", [Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temporaryBuildInfoPath -Destination $buildInfoPath -Force
  } finally {
    if (Test-Path -LiteralPath $temporaryBuildInfoPath -PathType Leaf) { Remove-Item -LiteralPath $temporaryBuildInfoPath -Force }
  }
  $completed = $true
  Write-Output ([pscustomobject]@{ Path=$zipPath; Sha256=$hash; Bytes=(Get-Item -LiteralPath $zipPath).Length; Version=$version; SourceCommit=$sourceCommit; BuildInfoPath=$buildInfoPath; AppFiles=$appManifest.files.Count; SignedCodeFiles=$appManifest.signing.signedFiles; SignedWith='self-signed local development certificate'; ProductionQualified=$false; SmartAppControlTested=$false } | ConvertTo-Json -Compress)
} finally {
  if (Test-Path -LiteralPath $tempRoot -PathType Container) {
    $resolvedTemp = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $tempRoot).Path)
    if ([IO.Path]::GetDirectoryName($resolvedTemp) -ine $outputRoot.TrimEnd('\') -or -not [IO.Path]::GetFileName($resolvedTemp).StartsWith('.portable-build-')) { throw 'Refusing cleanup outside the exact generated portable build directory.' }
    Remove-Item -LiteralPath $resolvedTemp -Recurse -Force
  }
  if (-not $completed -and (Test-Path -LiteralPath $zipPath -PathType Leaf)) { Remove-Item -LiteralPath $zipPath -Force }
}
