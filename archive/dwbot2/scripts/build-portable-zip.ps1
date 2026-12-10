[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$StagePath,
  [string]$OutputDirectory = '',
  [string]$CertificateThumbprint = '',
  [switch]$ExternalSigning,
  [switch]$PreviewExternalSigning,
  [string]$UnsignedSigningInput = '',
  [string]$SignedSigningInput = '',
  [string]$ExpectedSigningInputManifestSha256 = '',
  [string]$ExpectedSignerCertificateSha256 = '',
  [string]$CertificatePath = '' ,
  [string]$OutputFileName = '',
  [string]$SignToolPath = ''
)

$ErrorActionPreference = 'Stop'
$external = $ExternalSigning -or $PreviewExternalSigning
if ($ExternalSigning -and $PreviewExternalSigning) { throw 'Choose either external signing or unsigned preview.' }
if ($external -and ($CertificateThumbprint -or $CertificatePath -or [string]::IsNullOrWhiteSpace($OutputDirectory))) { throw 'External portable builds require an explicit output directory and no local development certificate.' }
if (-not $ExternalSigning -and ($UnsignedSigningInput -or $SignedSigningInput -or $ExpectedSigningInputManifestSha256 -or $ExpectedSignerCertificateSha256)) { throw 'Signed input parameters require -ExternalSigning.' }
if ($ExternalSigning -and (-not $UnsignedSigningInput -or -not $SignedSigningInput -or $ExpectedSigningInputManifestSha256 -notmatch '^[a-fA-F0-9]{64}$' -or $ExpectedSignerCertificateSha256 -notmatch '^[a-fA-F0-9]{64}$')) { throw 'External signing requires original and returned inputs and independent manifest and certificate SHA-256 pins.' }
function Get-PortableHash([string]$Path) {
  (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}
function Assert-PortableTree([string]$Root) {
  $item = Get-Item -LiteralPath $Root -Force
  if ($item -isnot [IO.DirectoryInfo] -or -not $item.Exists) { throw 'Portable input must be an existing directory.' }
  for ($parent=$item; $null -ne $parent; $parent=$parent.Parent) {
    if (($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Portable directory ancestors may not be links.' }
  }
  foreach ($child in Get-ChildItem -LiteralPath $Root -Recurse -Force) {
    if (($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Portable input must not contain links.' }
  }
}
function Assert-PortableStage([string]$Root,[object]$Manifest) {
  Assert-PortableTree $Root
  if ($Manifest.packageKind -cne 'windows-application-stage' -or $Manifest.fullInstallerBuilt -ne $false -or -not ($Manifest.files -is [array]) -or $Manifest.files.Count -lt 1) { throw 'Invalid portable stage manifest.' }
  $listed=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($record in $Manifest.files) {
    $relative=[string]$record.path
    if (-not $relative -or $relative -match '(^/|:|\\|(^|/)\.\.?(/|$)|//|/$)' -or -not $listed.Add($relative) -or $record.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $null -eq $record.bytes) { throw 'Invalid or duplicate portable stage path.' }
    $file=Get-Item -LiteralPath (Join-Path $Root $relative) -Force
    if ($file -isnot [IO.FileInfo] -or $file.Length -ne [long]$record.bytes -or (Get-PortableHash $file.FullName) -cne $record.sha256) { throw ('Portable stage file mismatch: '+$relative) }
  }
  $files=@(Get-ChildItem -LiteralPath $Root -File -Recurse -Force)
  if ($files.Count -ne ($listed.Count+1)) { throw 'Portable stage file count differs from manifest.' }
  foreach ($file in $files) {
    $relative=$file.FullName.Substring($Root.TrimEnd('\').Length+1).Replace('\','/')
    if ($relative -cne 'application-stage-manifest.json' -and -not $listed.Contains($relative)) { throw 'Unmanifested file in portable stage.' }
  }
}
function Assert-PortableArchive([object]$Archive,[string]$Root) {
  $expected=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
  foreach ($file in Get-ChildItem -LiteralPath $Root -File -Recurse -Force) {
    $relative=$file.FullName.Substring($Root.TrimEnd('\').Length+1).Replace('\','/')
    $expected.Add($relative,[pscustomobject]@{bytes=$file.Length;sha256=(Get-PortableHash $file.FullName)})
  }
  $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($entry in $Archive.Entries) {
    $relative=$entry.FullName.Replace('\','/')
    if ($relative -match '(^/|:|(^|/)\.\.?(/|$)|//|(^|/)\.(git|env)([./]|$)|\.(pfx|p12|key|pem)$|(^|/)secrets?(/|$))') { throw 'Unsafe path or private material in portable ZIP.' }
    if ($relative.EndsWith('/') -and $entry.Length -eq 0) { continue }
    if (-not $seen.Add($relative) -or -not $expected.ContainsKey($relative) -or $entry.Length -ne $expected[$relative].bytes) { throw 'Duplicate, unexpected or size-mismatched portable ZIP member.' }
    $stream=$entry.Open()
    try {
      $sha=[Security.Cryptography.SHA256]::Create()
      try { $hash=([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() }
    } finally { $stream.Dispose() }
    if ($hash -cne $expected[$relative].sha256) { throw ('Portable ZIP member hash mismatch: '+$relative) }
  }
  if ($seen.Count -ne $expected.Count) { throw 'Portable ZIP omits a required file.' }
}
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$sourceStage = [IO.Path]::GetFullPath($StagePath)
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) { $OutputDirectory = Join-Path $projectRoot 'dist' }
$outputRoot = [IO.Path]::GetFullPath($OutputDirectory)
$manifestPath = Join-Path $sourceStage 'application-stage-manifest.json'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { throw 'The portable package requires an application-stage manifest.' }
if (-not $external) {
if (-not $CertificateThumbprint) { throw 'Local development signing requires -CertificateThumbprint.' }
if (-not $CertificatePath) { $CertificatePath = Join-Path $projectRoot 'secrets\dev-signing.cer' }
$certificateFile = [IO.Path]::GetFullPath($CertificatePath)
if (-not (Test-Path -LiteralPath $certificateFile -PathType Leaf)) { throw 'Run scripts/create-dev-cert.ps1 before building the local development ZIP.' }
$thumbprint = ($CertificateThumbprint -replace '\s','').ToUpperInvariant()
$certificate = Get-ChildItem Cert:\CurrentUser\My -ErrorAction Stop | Where-Object { $_.Thumbprint -eq $thumbprint -and $_.HasPrivateKey } | Select-Object -First 1
if (-not $certificate -or $certificate.Subject -ne 'CN=DWBOT Local Development Code Signing' -or $certificate.Subject -ne $certificate.Issuer) { throw 'The requested certificate is not the expected local self-signed DWBOT development certificate.' }
}
if ($external) {
  $roots=@($sourceStage)
  if ($ExternalSigning) { $roots+=@([IO.Path]::GetFullPath($UnsignedSigningInput),[IO.Path]::GetFullPath($SignedSigningInput)) }
  foreach ($root in $roots) {
    Assert-PortableTree $root
    if ($outputRoot.Equals($root,[StringComparison]::OrdinalIgnoreCase) -or $outputRoot.StartsWith($root.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase) -or $root.StartsWith($outputRoot.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Portable output must not overlap its inputs.' }
  }
  if ($outputRoot -eq [IO.Path]::GetPathRoot($outputRoot) -or (Test-Path -LiteralPath $outputRoot)) { throw 'External portable output must be a new directory.' }
  for ($parent=(Get-Item -LiteralPath (Split-Path -Parent $outputRoot) -Force); $null -ne $parent; $parent=$parent.Parent) {
    if ($parent -isnot [IO.DirectoryInfo] -or -not $parent.Exists -or ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'External portable output requires an existing non-linked parent directory.' }
  }
}
if (-not $external -and -not (Test-Path -LiteralPath $outputRoot -PathType Container)) { New-Item -ItemType Directory -Path $outputRoot -Force | Out-Null }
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
if (Test-Path -LiteralPath (Join-Path $sourceStage 'third-party/source-materials')) { throw 'Build-only source evidence must not enter the portable payload; rebuild the application stage.' }
if ($external) {
  if ($packageManifest.signed -ne $false -or $packageManifest.productionBuildGuards.syntheticTestModeEnabled -ne $false) { throw 'External portable build requires an unsigned production-guarded source stage.' }
  Assert-PortableStage $sourceStage $packageManifest
}
$channel=if ($ExternalSigning) { 'external-reconciled-review' } elseif ($PreviewExternalSigning) { 'unsigned-preview' } else { 'local-development' }
$kind=if ($ExternalSigning) { 'portable-external-signed-candidate' } elseif ($PreviewExternalSigning) { 'portable-unsigned-preview' } else { 'portable-development-zip' }
$label=if ($ExternalSigning) { 'external-signed-candidate' } elseif ($PreviewExternalSigning) { 'unsigned-preview' } else { 'local-self-signed' }
$base = 'DWBOT-Portable-' + $version + '-' + $label + '-' + $sourceCommit.Substring(0,8)
if ([string]::IsNullOrWhiteSpace($OutputFileName)) {
  $OutputFileName = $base + '-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ') + '.zip'
}
if ($OutputFileName -notmatch '^[A-Za-z0-9._-]+\.zip$') { throw 'OutputFileName must be a simple ZIP filename without path components.' }
if ($external -and $OutputFileName -cnotmatch ('^DWBOT-Portable-[A-Za-z0-9._-]+-'+$label+'-[a-f0-9]{8}(?:-[A-Za-z0-9._-]+)?\.zip$')) { throw 'External portable filename must identify its candidate or preview status.' }
$zipPath = Join-Path $outputRoot $OutputFileName
if ((Test-Path -LiteralPath $zipPath) -or (Test-Path -LiteralPath ($zipPath+'.sha256'))) { throw "Output already exists and will not be overwritten: $zipPath" }
if (-not $PreviewExternalSigning -and [string]::IsNullOrWhiteSpace($SignToolPath)) {
  $signToolCommand = Get-Command signtool.exe -ErrorAction SilentlyContinue
  if ($signToolCommand) { $SignToolPath = $signToolCommand.Source }
}
if (-not $PreviewExternalSigning -and (-not $SignToolPath -or -not (Test-Path -LiteralPath $SignToolPath -PathType Leaf))) { throw 'signtool.exe is required; pass -SignToolPath or install the Windows SDK signing tools.' }
$tempRoot = Join-Path $outputRoot ('.portable-build-' + [guid]::NewGuid().ToString('N'))
$appRoot = Join-Path $tempRoot 'app'
$completed = $false
$createdOutput=$false
$reconciliationRoot=$null
$reconciliationHash=$null
$upstreamHash=$null
try {
  if ($external) { New-Item -ItemType Directory -Path $outputRoot -ErrorAction Stop | Out-Null; $createdOutput=$true }
  New-Item -ItemType Directory -Path $tempRoot | Out-Null
  if ($ExternalSigning) {
    $reconciliationRoot=Join-Path $outputRoot ('.portable-reconciliation-'+[guid]::NewGuid().ToString('N'))
    & (Join-Path $PSScriptRoot 'build-windows-installer.ps1') -StagePath $sourceStage -OutputDirectory $reconciliationRoot -ReconcileExternalSigning -UnsignedSigningInput $UnsignedSigningInput -SignedSigningInput $SignedSigningInput -ExpectedSigningInputManifestSha256 $ExpectedSigningInputManifestSha256 -ExpectedSignerCertificateSha256 $ExpectedSignerCertificateSha256 -SignToolPath $SignToolPath | Out-Null
    $evidence=Join-Path $reconciliationRoot 'reconciliation-manifest.json'
    $reconciliationHash=Get-PortableHash $evidence
    $reconciliation=Get-Content -LiteralPath $evidence -Raw | ConvertFrom-Json
    if ($reconciliation.packageKind -cne 'reconciled-external-signing-review' -or $reconciliation.productionQualified -ne $false -or $reconciliation.signerCertificateSha256 -cne $ExpectedSignerCertificateSha256.ToLowerInvariant() -or $reconciliation.originalSigningInputManifestSha256 -cne $ExpectedSigningInputManifestSha256.ToLowerInvariant() -or $reconciliation.originalStageManifestSha256 -cne (Get-PortableHash $manifestPath) -or $reconciliation.files.Count -ne 8) { throw 'Portable reconciliation evidence is invalid.' }
    Move-Item -LiteralPath (Join-Path $reconciliationRoot 'application-stage-ci') -Destination $appRoot -ErrorAction Stop
    if ((Get-PortableHash (Join-Path $appRoot 'application-stage-manifest.json')) -cne $reconciliation.reconciledStageManifestSha256) { throw 'Portable reconciled stage manifest changed.' }
    Copy-Item -LiteralPath $evidence -Destination (Join-Path $tempRoot 'RECONCILIATION-MANIFEST.json') -ErrorAction Stop
    if ((Get-PortableHash (Join-Path $tempRoot 'RECONCILIATION-MANIFEST.json')) -cne $reconciliationHash) { throw 'Portable reconciliation sidecar changed.' }
  } else {
    New-Item -ItemType Directory -Path $appRoot | Out-Null
    Get-ChildItem -LiteralPath $sourceStage -Force | Copy-Item -Destination $appRoot -Recurse -Force
    if (-not $external) {
      $signer = Join-Path $PSScriptRoot 'sign-binaries.ps1'
      & $signer -StagePath $appRoot -CertificateThumbprint $thumbprint -SignToolPath $SignToolPath -LocalDevelopmentSigning
      if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw 'Local development signing failed.' }
    }
  }
  if ($external) {
    $appManifest=Get-Content -LiteralPath (Join-Path $appRoot 'application-stage-manifest.json') -Raw | ConvertFrom-Json
    Assert-PortableStage $appRoot $appManifest
    if ($ExternalSigning) {
      if ($appManifest.signed -ne $true -or $appManifest.signing.channel -cne 'external-reconciled-review' -or $appManifest.signing.productionQualified -ne $false) { throw 'Expected review-only reconciled stage.' }
    } elseif ($appManifest.signed -ne $false -or (Get-PortableHash (Join-Path $appRoot 'application-stage-manifest.json')) -cne (Get-PortableHash $manifestPath)) { throw 'Unsigned portable preview stage changed.' }
    $reviewPath=Join-Path $outputRoot ('.portable-inventory-'+[guid]::NewGuid().ToString('N')+'.json')
    try {
      & (Join-Path $PSScriptRoot 'inventory-binaries.ps1') -Root $appRoot -OutputPath $reviewPath -FoundationReview | Out-Null
      $review=(Get-Content -LiteralPath $reviewPath -Raw | ConvertFrom-Json).foundationReview
      if ($review.upstreamNativeIntegrityVerified -ne $true -or $review.generatedLauncherNotApproved.Count -ne 0 -or $review.firstPartySigningTargets.Count -ne 6) { throw 'Portable upstream integrity verification failed.' }
      $upstreamHash=$review.upstreamNativeInventorySha256
      if ($ExternalSigning -and $upstreamHash -cne $reconciliation.upstreamNativeInventorySha256) { throw 'Portable upstream inventory differs from reconciled stage.' }
    } finally { if (Test-Path -LiteralPath $reviewPath -PathType Leaf) { Remove-Item -LiteralPath $reviewPath -Force } }
  }

  foreach ($document in @('HOW_TO_RUN.md', 'LICENSE', 'PRIVACY.md')) {
    $documentPath = Join-Path $projectRoot $document
    if (-not (Test-Path -LiteralPath $documentPath -PathType Leaf)) { throw "$document is required in the portable package." }
    Copy-Item -LiteralPath $documentPath -Destination (Join-Path $tempRoot $document)
  }
  if (-not $external) { Copy-Item -LiteralPath $certificateFile -Destination (Join-Path $tempRoot 'dev-signing.cer') }
  $appManifest = Get-Content -LiteralPath (Join-Path $appRoot 'application-stage-manifest.json') -Raw | ConvertFrom-Json
  $builtAtUtc = [DateTime]::UtcNow.ToString('o')
  $buildInfo = [ordered]@{
    schemaVersion = 1
    version = $version
    sourceCommit = $sourceCommit
    sourceTreeClean = $true
    packageFile = $OutputFileName
    signingChannel = $channel
    productionQualified = $false
    smartAppControlEnforcementTested = $false
    builtAtUtc = $builtAtUtc
  }
  [IO.File]::WriteAllText((Join-Path $tempRoot 'BUILD_INFO.json'), ($buildInfo | ConvertTo-Json -Depth 8) + "`r`n", [Text.UTF8Encoding]::new($false))
  $release = [ordered]@{
    schemaVersion = 1
    packageKind = $kind
    version = $version
    signed = (-not $PreviewExternalSigning)
    signingChannel = $channel
    productionQualified = $false
    smartAppControlEnforcementTested = $false
    certificateThumbprint = $(if (-not $external) { $thumbprint } else { $null })
    sourceRevision = [ordered]@{ commitId = $sourceCommit; worktreeDirty = $false }
    appStageManifestSha256 = (Get-FileHash -LiteralPath (Join-Path $appRoot 'application-stage-manifest.json') -Algorithm SHA256).Hash.ToLowerInvariant()
    appFiles = $appManifest.files.Count
    builtAtUtc = $builtAtUtc
  }
  if ($external) {
    $release['productionRelease']=$false
    $release['originalStageManifestSha256']=Get-PortableHash $manifestPath
    $release['upstreamNativeInventorySha256']=$upstreamHash
    $release['reconciliationManifestSha256']=$reconciliationHash
    $release['signerCertificateSha256']=if ($ExternalSigning) { $ExpectedSignerCertificateSha256.ToLowerInvariant() } else { $null }
    $release['originalSigningInputManifestSha256']=if ($ExternalSigning) { $ExpectedSigningInputManifestSha256.ToLowerInvariant() } else { $null }
    $buildInfo['productionRelease']=$false
    [IO.File]::WriteAllText((Join-Path $tempRoot 'BUILD_INFO.json'), ($buildInfo | ConvertTo-Json -Depth 8) + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
  }
  [IO.File]::WriteAllText((Join-Path $tempRoot 'PORTABLE-MANIFEST.json'), ($release | ConvertTo-Json -Depth 8) + "`r`n", [Text.UTF8Encoding]::new($false))

  if (-not $external) {
    & (Join-Path $PSScriptRoot 'verify-signatures.ps1') -StageOnly -AllowLocalDevelopmentSigning -InstalledDirectory $appRoot -SignToolPath $SignToolPath
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw 'Portable app-stage signature verification failed.' }
  }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::CreateFromDirectory($tempRoot, $zipPath, [IO.Compression.CompressionLevel]::Optimal, $false)
  $archive = [IO.Compression.ZipFile]::OpenRead($zipPath)
  try {
    if ($external) { Assert-PortableArchive $archive $tempRoot }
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
  Write-Output ([pscustomobject]@{ Path=$zipPath; Sha256=$hash; Bytes=(Get-Item -LiteralPath $zipPath).Length; Version=$version; SourceCommit=$sourceCommit; BuildInfoPath=$buildInfoPath; AppFiles=$appManifest.files.Count; SignedCodeFiles=$appManifest.signing.signedFiles; SignedWith=$(if ($ExternalSigning) { 'externally reconciled certificate' } elseif ($PreviewExternalSigning) { 'none (preview)' } else { 'self-signed local development certificate' }); ProductionQualified=$false; SmartAppControlTested=$false } | ConvertTo-Json -Compress)
} finally {
  if (Test-Path -LiteralPath $tempRoot -PathType Container) {
    $resolvedTemp = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $tempRoot).Path)
    if ([IO.Path]::GetDirectoryName($resolvedTemp) -ine $outputRoot.TrimEnd('\') -or -not [IO.Path]::GetFileName($resolvedTemp).StartsWith('.portable-build-')) { throw 'Refusing cleanup outside the exact generated portable build directory.' }
    Remove-Item -LiteralPath $resolvedTemp -Recurse -Force
  }
  if ($reconciliationRoot -and (Test-Path -LiteralPath $reconciliationRoot -PathType Container)) {
    if ([IO.Path]::GetDirectoryName($reconciliationRoot) -ine $outputRoot.TrimEnd('\') -or -not [IO.Path]::GetFileName($reconciliationRoot).StartsWith('.portable-reconciliation-')) { throw 'Refusing cleanup outside portable reconciliation directory.' }
    Remove-Item -LiteralPath $reconciliationRoot -Recurse -Force
  }
  if (-not $completed) {
    foreach ($partial in @($zipPath,($zipPath+'.sha256'))) { if (Test-Path -LiteralPath $partial -PathType Leaf) { Remove-Item -LiteralPath $partial -Force } }
    if ($createdOutput -and (Test-Path -LiteralPath $outputRoot -PathType Container) -and -not (Get-ChildItem -LiteralPath $outputRoot -Force)) { Remove-Item -LiteralPath $outputRoot -Force }
  }
}
