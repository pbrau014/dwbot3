[CmdletBinding()]
param([Parameter(Mandatory)][string]$PackagePath, [switch]$ScanWithDefender, [switch]$VerifyStartup,
  [string]$ExpectedArchiveSha256, [string]$ExpectedSignerCertificateSha256, [string]$SignToolPath)

$ErrorActionPreference = 'Stop'
$package = Get-Item -LiteralPath $PackagePath
if ($package -isnot [IO.FileInfo] -or $package.Extension -ne '.zip' -or ($package.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Choose a regular non-linked portable ZIP file.' }
if ($ExpectedArchiveSha256 -and ($ExpectedArchiveSha256 -notmatch '^[a-fA-F0-9]{64}$' -or (Get-FileHash -LiteralPath $package.FullName -Algorithm SHA256).Hash -ine $ExpectedArchiveSha256)) { throw 'Portable ZIP differs from its independently supplied SHA-256.' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('dwbot-release-check-' + [guid]::NewGuid())
try {
  $archive = [IO.Compression.ZipFile]::OpenRead($package.FullName)
  try {
    $entries = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $total=[long]0
    if ($archive.Entries.Count -gt 5000) { throw 'Portable ZIP exceeds the supported file count.' }
    foreach ($entry in $archive.Entries) {
      $total+=$entry.Length
      if ($total -gt 1GB) { throw 'Portable ZIP exceeds the supported uncompressed size.' }
      $name = $entry.FullName.Replace('\','/')
      if ($name -match '(^/|:|(^|/)\.\.?(/|$)|(^|/)\.(git|env)([./]|$)|\.(pfx|p12|key|pem)$|(^|/)(secrets?|tests?)(/|$))' -or !$entries.Add($name)) {
        throw 'The archive contains a duplicate path, unsafe path, private material, or test content.'
      }
    }
    foreach ($required in @('HOW_TO_RUN.md','LICENSE','PRIVACY.md','BUILD_INFO.json','PORTABLE-MANIFEST.json','app/application-stage-manifest.json','app/node/node.exe')) {
      if (!$entries.Contains($required)) { throw "The archive is missing $required." }
    }
    $metadataEntry=$archive.GetEntry('PORTABLE-MANIFEST.json')
    if (-not $metadataEntry -or $metadataEntry.Length -gt 1MB) { throw 'Portable manifest is absent or oversized.' }
    $reader=[IO.StreamReader]::new($metadataEntry.Open(),[Text.Encoding]::UTF8,$true)
    try { $portable=$reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
    $external=$portable.packageKind -cin @('portable-external-signed-candidate','portable-unsigned-preview')
    if ($external) {
      if (-not $ExpectedArchiveSha256) { throw 'External portable verification requires an independently supplied archive SHA-256.' }
      if ($VerifyStartup) { throw 'Use isolated clean-machine acceptance for external portable packages; this verifier does not execute them.' }
      $requiredRoot=@('HOW_TO_RUN.md','LICENSE','PRIVACY.md','BUILD_INFO.json','PORTABLE-MANIFEST.json')
      if ($portable.packageKind -ceq 'portable-external-signed-candidate') { $requiredRoot+= 'RECONCILIATION-MANIFEST.json' }
      foreach ($name in $entries) {
        if ($name -cne 'app/' -and -not $name.StartsWith('app/',[StringComparison]::Ordinal) -and $requiredRoot -cnotcontains $name) { throw 'Unexpected external portable root entry.' }
      }
      foreach ($name in $requiredRoot) { if (-not $entries.Contains($name)) { throw 'External portable package lacks required evidence.' } }
    } elseif ($portable.packageKind -cne 'portable-development-zip' -or -not $entries.Contains('dev-signing.cer')) { throw 'Unsupported portable package kind or missing development certificate.' }
  } finally {
    $archive.Dispose()
  }
  [IO.Compression.ZipFile]::ExtractToDirectory($package.FullName, $scratch)
  $build = Get-Content -LiteralPath (Join-Path $scratch 'BUILD_INFO.json') -Raw | ConvertFrom-Json
  if ($build.sourceCommit -notmatch '^[a-f0-9]{40,64}$' -or $build.packageFile -ne $package.Name) {
    throw 'Build metadata does not identify this archive and its source revision.'
  }
  $appRoot = Join-Path $scratch 'app'
  $stage = Get-Content -LiteralPath (Join-Path $appRoot 'application-stage-manifest.json') -Raw | ConvertFrom-Json
  if ($stage.packageKind -ne 'windows-application-stage' -or $stage.sourceRevision.commitId -ne $build.sourceCommit -or
      $stage.sourceRevision.worktreeDirty -ne $false -or !$stage.files) {
    throw 'The application stage does not match the clean source revision in BUILD_INFO.json.'
  }
  $listed = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach ($file in $stage.files) {
    $relative = ([string]$file.path).Replace('\','/')
    if (!$relative -or $relative -match '(^/|:|(^|/)\.\.?(/|$))' -or !$listed.Add($relative) -or
        $file.sha256 -notmatch '^[a-f0-9]{64}$') { throw 'The stage manifest contains an invalid file record.' }
    $candidate = Get-Item -LiteralPath (Join-Path $appRoot $relative)
    if ($candidate.PSIsContainer -or $candidate.Length -ne $file.bytes -or
        (Get-FileHash -LiteralPath $candidate.FullName -Algorithm SHA256).Hash -ne $file.sha256) {
      throw "Stage hash or size mismatch: $relative"
    }
  }
  if (!$listed.Contains('node/node.exe')) { throw 'The stage manifest does not cover the Node runtime.' }
  foreach ($candidate in Get-ChildItem -LiteralPath $appRoot -File -Recurse -Force) {
    $relative = $candidate.FullName.Substring($appRoot.Length + 1).Replace('\','/')
    if ($relative -ne 'application-stage-manifest.json' -and !$listed.Contains($relative)) {
      throw "Unlisted application file: $relative"
    }
  }
  if ($external) {
    $stageHash=(Get-FileHash -LiteralPath (Join-Path $appRoot 'application-stage-manifest.json') -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($portable.schemaVersion -ne 1 -or $portable.productionQualified -ne $false -or $portable.productionRelease -ne $false -or
        $portable.appStageManifestSha256 -cne $stageHash -or $portable.appFiles -ne $listed.Count -or $portable.sourceRevision.commitId -cne $build.sourceCommit -or
        $portable.sourceRevision.worktreeDirty -ne $false -or $portable.signingChannel -cne $build.signingChannel -or $build.productionQualified -ne $false -or
        $stage.productionBuildGuards.syntheticTestModeEnabled -ne $false) { throw 'External portable metadata is inconsistent.' }
    $reviewPath=Join-Path $scratch 'inventory-review.json'
    & (Join-Path $PSScriptRoot 'inventory-binaries.ps1') -Root $appRoot -OutputPath $reviewPath -FoundationReview | Out-Null
    $review=(Get-Content -LiteralPath $reviewPath -Raw | ConvertFrom-Json).foundationReview
    if ($review.upstreamNativeIntegrityVerified -ne $true -or $review.upstreamNativeInventorySha256 -cne $portable.upstreamNativeInventorySha256 -or $review.firstPartySigningTargets.Count -ne 6) { throw 'External portable native inventory verification failed.' }
    if ($portable.packageKind -ceq 'portable-external-signed-candidate') {
      if ($portable.signed -ne $true -or $stage.signed -ne $true -or $stage.signing.channel -cne 'external-reconciled-review' -or $stage.signing.productionQualified -ne $false -or
          $ExpectedSignerCertificateSha256 -notmatch '^[a-fA-F0-9]{64}$' -or $portable.signerCertificateSha256 -ine $ExpectedSignerCertificateSha256) { throw 'External signed portable requires an independently pinned signer and a reconciled stage.' }
      $evidencePath=Join-Path $scratch 'RECONCILIATION-MANIFEST.json'
      if ((Get-FileHash -LiteralPath $evidencePath -Algorithm SHA256).Hash -ine $portable.reconciliationManifestSha256) { throw 'Portable reconciliation evidence digest mismatch.' }
      $evidence=Get-Content -LiteralPath $evidencePath -Raw | ConvertFrom-Json
      if ($evidence.packageKind -cne 'reconciled-external-signing-review' -or $evidence.productionQualified -ne $false -or $evidence.reconciledStageManifestSha256 -cne $stageHash -or
          $evidence.originalSigningInputManifestSha256 -cne $portable.originalSigningInputManifestSha256 -or $evidence.originalStageManifestSha256 -cne $portable.originalStageManifestSha256 -or
          $evidence.signerCertificateSha256 -ine $ExpectedSignerCertificateSha256 -or $evidence.upstreamNativeInventorySha256 -cne $portable.upstreamNativeInventorySha256 -or $evidence.files.Count -ne 8) { throw 'Portable reconciliation evidence is inconsistent.' }
      if (-not $SignToolPath) { $command=Get-Command signtool.exe -ErrorAction SilentlyContinue; if ($command) { $SignToolPath=$command.Source } }
      if (-not $SignToolPath -or -not (Test-Path -LiteralPath $SignToolPath -PathType Leaf)) { throw 'External signed portable verification requires Windows SDK SignTool.' }
      foreach ($relative in $review.firstPartySigningTargets) {
        $target=Join-Path $appRoot $relative
        $record=@($evidence.files | Where-Object { $_.path -ceq ('application-stage-ci/'+$relative) })
        if ($record.Count -ne 1 -or (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ine $record[0].sha256 -or (Get-Item -LiteralPath $target).Length -ne $record[0].bytes) { throw 'Portable signed target differs from reconciliation evidence.' }
        $signature=Get-AuthenticodeSignature -LiteralPath $target
        if ($signature.Status -ne 'Valid' -or -not $signature.TimeStamperCertificate -or -not $signature.SignerCertificate -or $signature.SignerCertificate.Subject -eq $signature.SignerCertificate.Issuer) { throw 'Portable signing target lacks a trusted timestamped signature.' }
        $sha=[Security.Cryptography.SHA256]::Create()
        try { $fingerprint=[BitConverter]::ToString($sha.ComputeHash($signature.SignerCertificate.RawData)).Replace('-','') } finally { $sha.Dispose() }
        if ($fingerprint -ine $ExpectedSignerCertificateSha256 -or -not ($signature.SignerCertificate.EnhancedKeyUsageList | Where-Object { [string]$_.ObjectId -eq '1.3.6.1.5.5.7.3.3' })) { throw 'Portable signer identity or Code Signing EKU differs from policy.' }
        $verification=& $SignToolPath verify /pa /all /v /tw $target 2>&1
        if ($LASTEXITCODE -ne 0) { throw ('Portable SignTool verification failed: '+($verification -join ' ')) }
      }
    } elseif ($portable.signed -ne $false -or $stage.signed -ne $false -or $portable.originalStageManifestSha256 -cne $stageHash -or $portable.signingChannel -cne 'unsigned-preview') { throw 'Unsigned portable preview metadata differs from its stage.' }
    if ((Get-FileHash -LiteralPath $package.FullName -Algorithm SHA256).Hash -ine $ExpectedArchiveSha256) { throw 'Portable archive changed during verification.' }
  }
  $defender = 'Not run'
  if ($ScanWithDefender) {
    $platform = Join-Path $env:ProgramData 'Microsoft/Windows Defender/Platform'
    $scanTool = Get-ChildItem -LiteralPath $platform -Directory -ErrorAction SilentlyContinue |
      Sort-Object Name -Descending | ForEach-Object { Join-Path $_.FullName 'MpCmdRun.exe' } |
      Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (!$scanTool) { $scanTool = Join-Path $env:ProgramFiles 'Windows Defender/MpCmdRun.exe' }
    if (!(Test-Path -LiteralPath $scanTool -PathType Leaf)) { throw 'Microsoft Defender command-line scanner is unavailable.' }
    $scanOutput = & $scanTool -Scan -ScanType 3 -File $package.FullName -DisableRemediation 2>&1
    $scanExitCode = $LASTEXITCODE
    if ($scanExitCode -ne 0) {
      $scanOutput | Select-Object -Last 12 | Write-Host
      throw "Microsoft Defender did not return a clean scan result (exit $scanExitCode)."
    }
    $defender = 'Passed'
  }
  $startup = 'Not run'
  if ($VerifyStartup) {
    $smokePath = Join-Path $appRoot 'release-smoke.mjs'
    $smoke = @'
import assert from 'node:assert/strict';
import path from 'node:path';
import { startLocalServer } from './src/runtime/http-server.js';
const credentials = new Map();
const credentialStore = {
  async get(name) { return credentials.get(name) ?? null; },
  async has(name) { return credentials.has(name); },
  async set(name, value) { credentials.set(name, value); return true; },
  async delete(name) { return credentials.delete(name); },
};
const app = await startLocalServer({
  port: 0,
  dataDir: path.resolve('../smoke-data'),
  backupDestinationDirectory: path.resolve('../smoke-backups'),
  credentialStore,
});
try {
  const reply = await fetch(app.origin + '/api/health', { signal: AbortSignal.timeout(10000) });
  assert.equal(reply.status, 200);
  await reply.json();
} finally {
  await app.close();
}
'@
    [IO.File]::WriteAllText($smokePath, $smoke)
    $runtime = Join-Path $appRoot 'node/node.exe'
    $stderr = Join-Path $scratch 'startup.stderr.log'
    $process = Start-Process -FilePath $runtime -ArgumentList 'release-smoke.mjs' -WorkingDirectory $appRoot -WindowStyle Hidden -PassThru -RedirectStandardError $stderr
    try {
      if (!$process.WaitForExit(60000)) { throw 'The extracted runtime did not finish its health check within 60 seconds.' }
      if ($process.ExitCode -ne 0) {
        Get-Content -LiteralPath $stderr -Tail 12 | Write-Host
        throw "The extracted runtime health check failed (exit $($process.ExitCode))."
      }
      $startup = 'Passed'
    } finally {
      if (!$process.HasExited) { $process.Kill(); $process.WaitForExit() }
      $process.Dispose()
    }
  }
  [pscustomobject]@{
    Package = $package.FullName
    SourceCommit = $build.sourceCommit
    ArchiveSha256 = (Get-FileHash -LiteralPath $package.FullName -Algorithm SHA256).Hash
    RuntimeSha256 = (Get-FileHash -LiteralPath (Join-Path $scratch 'app/node/node.exe') -Algorithm SHA256).Hash
    Extraction = 'Passed'
    StageFilesVerified = $listed.Count
    Defender = $defender
    RuntimeHealth = $startup
  }
} finally {
  if (Test-Path -LiteralPath $scratch) {
    $resolved = (Resolve-Path -LiteralPath $scratch).Path
    if ($resolved -ne $scratch) { throw 'Unexpected extraction location.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
}
