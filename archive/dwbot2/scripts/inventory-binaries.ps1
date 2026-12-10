param(
  [Parameter(Mandatory=$true)][string]$Root,
  [string]$OutputPath = '',
  [switch]$FoundationReview
)

$ErrorActionPreference = 'Stop'
$binaryExtensions = @('.exe', '.dll', '.pyd', '.sys', '.ocx')
$powershellExtensions = @('.ps1', '.psm1', '.psd1')
$scriptExtensions = @('.bat', '.cmd', '.js', '.cjs', '.mjs', '.vbs', '.wsf', '.py')
$nativeAuditExtensions = @('.node', '.cat')
$rootPath = [IO.Path]::GetFullPath($Root)
if (-not (Test-Path -LiteralPath $rootPath -PathType Container)) { throw "Inventory root does not exist: $rootPath" }
if ([string]::IsNullOrWhiteSpace($OutputPath)) {
  $OutputPath = Join-Path (Split-Path -Parent $rootPath) ((Split-Path -Leaf $rootPath) + '.signing-inventory.json')
}
$outputFullPath = [IO.Path]::GetFullPath($OutputPath)
if ($outputFullPath.StartsWith($rootPath.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Inventory output must be outside the inventoried root.'
}

function Get-FileSha256([string]$Path) {
  $stream = [IO.File]::OpenRead($Path)
  try {
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
    finally { $algorithm.Dispose() }
  } finally { $stream.Dispose() }
}

if ($FoundationReview) {
  $rootItem=Get-Item -LiteralPath $rootPath -Force
  for ($parent=$rootItem; $null -ne $parent; $parent=$parent.Parent) {
    if (($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Foundation review root may not use linked directories.' }
  }
  foreach ($item in Get-ChildItem -LiteralPath $rootPath -Recurse -Force) {
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Foundation review may not contain linked files or directories.' }
  }
}
function Test-PeFile([string]$Path) {
  $stream=[IO.File]::OpenRead($Path)
  try {
    if ($stream.Length -lt 64) { return $false }
    $reader=[IO.BinaryReader]::new($stream)
    try {
      if ($reader.ReadUInt16() -ne 0x5a4d) { return $false }
      $stream.Position=60
      $offset=[long]$reader.ReadUInt32()
      if ($offset -lt 64 -or $offset+24 -gt $stream.Length) { return $false }
      $stream.Position=$offset
      return ($reader.ReadUInt32() -eq 0x4550)
    } finally { $reader.Dispose() }
  } finally { $stream.Dispose() }
}
$files = New-Object 'System.Collections.Generic.List[object]'
Get-ChildItem -LiteralPath $rootPath -Recurse -File -Force | Sort-Object FullName | ForEach-Object {
  $file = $_
  $extension = $file.Extension.ToLowerInvariant()
  $nativeAuditOnly = $FoundationReview -and ($nativeAuditExtensions -contains $extension)
  if ($FoundationReview -and $binaryExtensions -notcontains $extension -and $extension -ne '.node' -and (Test-PeFile $file.FullName)) {
    throw ('Native PE file has an unclassified extension: '+$file.FullName)
  }
  if (($binaryExtensions -notcontains $extension) -and ($powershellExtensions -notcontains $extension) -and ($scriptExtensions -notcontains $extension) -and -not $nativeAuditOnly) { return }
  if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Refusing to inventory a linked file: $($file.FullName)" }
  $relative = $file.FullName.Substring($rootPath.TrimEnd('\').Length + 1).Replace('\', '/')
  $signatureStatus = 'HashOnly'
  $signerSubject = $null
  $timestampSubject = $null
  $kind = if ($binaryExtensions -contains $extension) { 'binary' } elseif ($powershellExtensions -contains $extension) { 'powershell-script' } else { 'script-or-command-file' }
  $authenticodeSupported = ($binaryExtensions -contains $extension) -or ($powershellExtensions -contains $extension)
  if ($authenticodeSupported -or $nativeAuditOnly) {
    try {
      $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName -ErrorAction Stop
      $signatureStatus = [string]$signature.Status
      if ($signature.SignerCertificate) { $signerSubject = [string]$signature.SignerCertificate.Subject }
      if ($signature.TimeStamperCertificate) { $timestampSubject = [string]$signature.TimeStamperCertificate.Subject }
    } catch { $signatureStatus = 'InspectionError: ' + $_.Exception.Message }
  }
  $isThirdPartyPath = $relative -match '^(node|python|node_modules)/'
  $classification = if ($signatureStatus -eq 'Valid') {
    if ($signerSubject -match '(?i)(Microsoft Corporation|Microsoft Windows|OpenJS Foundation|Python Software Foundation)') { 'signed-vendor-runtime' }
    else { 'signed-publisher-or-vendor' }
  } elseif ($nativeAuditOnly) {
    'native-upstream-audit'
  } elseif (-not $authenticodeSupported) {
    'hash-only-script-or-asset'
  } elseif ($signatureStatus -eq 'NotSigned' -and $authenticodeSupported) {
    if ($isThirdPartyPath) { 'unsigned-third-party-review-and-sign' } else { 'unsigned-application-candidate' }
  } elseif ($signatureStatus -eq 'NotApplicable') { 'hash-only-script-or-asset' }
  else { 'signature-invalid-or-inspection-error' }
  $files.Add([pscustomobject]@{
    path = $relative
    bytes = [long]$file.Length
    sha256 = Get-FileSha256 $file.FullName
    kind = $kind
    authenticodeSupportedByReleasePipeline = [bool]$authenticodeSupported
    signatureStatus = $signatureStatus
    signerSubject = $signerSubject
    timestampSubject = $timestampSubject
    classification = $classification
  })
}

$fileArray = $files.ToArray()
$signableCount = 0
foreach ($entry in $fileArray) { if ($entry.authenticodeSupportedByReleasePipeline) { $signableCount++ } }
$report = [ordered]@{
  schemaVersion = 1
  generatedAt = [DateTime]::UtcNow.ToString('o')
  root = $rootPath
  policy = 'Preserve valid Microsoft/vendor signatures. Sign unsigned PE and PowerShell files with the application publisher only after reviewing dependency redistribution terms. Hash-only scripts/assets are covered by the signed installer and stage manifest.'
  totalFiles = $files.Count
  signableFiles = $signableCount
  files = $fileArray
}
if ($FoundationReview) {
  $projectLockPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'packaging/windows/runtime-lock.json'
  $stagedLockPath = Join-Path $rootPath 'packaging/windows/runtime-lock.json'
  if (-not (Test-Path -LiteralPath $stagedLockPath -PathType Leaf) -or
      (Get-FileSha256 $projectLockPath) -cne (Get-FileSha256 $stagedLockPath)) {
    throw 'Foundation review requires the staged runtime lock to match the source checkout.'
  }
  $runtimeLock = Get-Content -LiteralPath $projectLockPath -Raw | ConvertFrom-Json
  $lock = $runtimeLock.upstreamNativeInventory
  if ($lock.schemaVersion -ne 1 -or
      $lock.canonicalFormat -cne 'ordinal-path-tab-decimal-size-tab-lowercase-sha256-lf-utf8' -or
      [int]$lock.fileCount -lt 1 -or [string]$lock.sha256 -cnotmatch '^[a-f0-9]{64}$' -or
      $lock.excludedGeneratedLauncher -cne 'python/Lib/site-packages/bin/wowsreplay.exe') {
    throw 'The committed upstream native inventory lock is invalid.'
  }
  $firstParty = @(
    'launch-dwbot.ps1'
    'scripts/build-participant-viewer-package.ps1'
    'scripts/launch-location.ps1'
    'scripts/verify-participant-viewer-package.ps1'
    'src/runtime/windows-credential-helper.ps1'
    'src/runtime/windows-sleep-guard.ps1'
  )
  $nativeExtensions = @($binaryExtensions + $powershellExtensions + $nativeAuditExtensions)
  $native = @($fileArray | Where-Object { $nativeExtensions -contains [IO.Path]::GetExtension($_.path).ToLowerInvariant() })
  $firstPartyEntries = @($native | Where-Object { $firstParty -ccontains $_.path })
  if ($firstPartyEntries.Count -ne $firstParty.Count) { throw 'A required first-party signing target is missing.' }
  $upstream = @($native | Where-Object { $_.path -cmatch '^(node|python|node_modules)/' -and $_.path -cne $lock.excludedGeneratedLauncher })
  $generated = @($native | Where-Object { $_.path -ceq $lock.excludedGeneratedLauncher })
  if ($generated.Count -ne 0) { throw 'Build-host-bound replay console launcher must not enter an application stage.' }
  if (($firstPartyEntries.Count + $upstream.Count) -ne $native.Count) {
    throw 'Unclassified native executable or signing target in the application stage.'
  }
  if ($upstream.Count -ne [int]$lock.fileCount) { throw 'Upstream native file count differs from the committed inventory.' }
  $lines = [string[]]@($upstream | ForEach-Object {
    $_.path + [char]9 + ([long]$_.bytes).ToString([Globalization.CultureInfo]::InvariantCulture) + [char]9 + $_.sha256
  })
  [Array]::Sort($lines, [StringComparer]::Ordinal)
  $canonical = [Text.UTF8Encoding]::new($false).GetBytes(($lines -join [char]10) + [char]10)
  $algorithm = [Security.Cryptography.SHA256]::Create()
  try { $inventoryHash = ([BitConverter]::ToString($algorithm.ComputeHash($canonical))).Replace('-', '').ToLowerInvariant() }
  finally { $algorithm.Dispose() }
  # The original 99-row inventory authenticates Node 26.13.1. Preserve its digest
  # and prove that the independently authenticated 26.15.0 ZIP executable is the
  # only changed row; never infer approval from the current staged inventory.
  $historicalInventoryHash = $inventoryHash
  if ($runtimeLock.runtime.version -ceq '26.15.0') {
    if ($lock.sha256 -cne 'b482722deae5caf34b715d826147dbed77524413f1c3cb909c4aeb34edaa497c' -or [int]$lock.fileCount -ne 99 -or
        $runtimeLock.runtime.officialShasumsSignatureIndependentlyVerified -ne $true -or
        $runtimeLock.runtime.archiveSha256FromOfficialSignedShasums -cne '879421a4c4fc4c77a55c8e12ac1e1dadb3c4d4a52292d89d86a853468ba97f53' -or
        $runtimeLock.runtime.nodeExeSha256 -cne '0f5adbd4ce3862a1e2105a32f0eeef8343ce57292547ca2e41b2f82ffb86dc73' -or
        [long]$runtimeLock.runtime.independentCandidateVerification.zipNodeExeBytes -ne 99943752) {
      throw 'Authenticated Node inventory transition does not match the locked release evidence.'
    }
    $nodeRows = @($upstream | Where-Object { $_.path -ceq 'node/node.exe' })
    if ($nodeRows.Count -ne 1 -or [long]$nodeRows[0].bytes -ne 99943752 -or $nodeRows[0].sha256 -cne $runtimeLock.runtime.nodeExeSha256) {
      throw 'Staged Node executable does not match the authenticated 26.15.0 ZIP executable.'
    }
    $currentNodeLine = 'node/node.exe' + [char]9 + '99943752' + [char]9 + '0f5adbd4ce3862a1e2105a32f0eeef8343ce57292547ca2e41b2f82ffb86dc73'
    $historicalNodeLine = 'node/node.exe' + [char]9 + '100089160' + [char]9 + 'f5109dc868ec38703ad8f305e0aceece717cb60d4889873f434017af4e96cccb'
    $historicalLines = [string[]]@($lines | ForEach-Object {
      if ($_ -ceq $currentNodeLine) { $historicalNodeLine } else { $_ }
    })
    [Array]::Sort($historicalLines, [StringComparer]::Ordinal)
    $historicalCanonical = [Text.UTF8Encoding]::new($false).GetBytes(($historicalLines -join [char]10) + [char]10)
    $historicalAlgorithm = [Security.Cryptography.SHA256]::Create()
    try { $historicalInventoryHash = ([BitConverter]::ToString($historicalAlgorithm.ComputeHash($historicalCanonical))).Replace('-', '').ToLowerInvariant() }
    finally { $historicalAlgorithm.Dispose() }
    if ($historicalInventoryHash -cne $lock.sha256 -or $inventoryHash -cne 'ff443d4adf175a34bf2961dc8330adf22b70ceec1e97e5a090350cbf611ddafa') {
      throw 'Upstream native inventory differs beyond the exact authenticated Node 26.15.0 transition.'
    }
  } elseif ($inventoryHash -cne $lock.sha256) {
    throw 'Upstream native file paths, sizes or hashes differ from the committed inventory.'
  }
  $invalidSignatures = @($upstream | Where-Object {
    $_.signatureStatus -notin @('Valid', 'NotSigned') -or ($_.signatureStatus -eq 'Valid' -and -not $_.timestampSubject)
  })
  if ($invalidSignatures.Count -gt 0) { throw 'A reviewed upstream binary has an invalid, untrusted or untimestamped signature.' }
  if (@($firstPartyEntries | Where-Object { $_.signatureStatus -notin @('Valid','NotSigned') -or ($_.signatureStatus -eq 'Valid' -and -not $_.timestampSubject) }).Count -gt 0) { throw 'A first-party signing target has an invalid, untrusted or untimestamped signature.' }
  $report['policy'] = 'Foundation review only: sign first-party targets; preserve upstream binaries byte-for-byte. The build-host-bound replay launcher is excluded. This report does not authorize production signing.'
  foreach ($entry in $upstream) {
    if ($entry.classification -eq 'unsigned-third-party-review-and-sign') { $entry.classification = 'unsigned-upstream-preserve' }
  }
  $report['foundationReview'] = [ordered]@{
    schemaVersion = 1
    upstreamNativeFileCount = $upstream.Count
    upstreamNativeInventorySha256 = $inventoryHash
    historicalUpstreamNativeInventorySha256 = $historicalInventoryHash
    upstreamNativeIntegrityVerified = $true
    firstPartySigningTargets = @($firstPartyEntries | ForEach-Object { $_.path })
    upstreamPreserveWithoutPublisherSigning = @($upstream | ForEach-Object { $_.path })
    generatedLauncherNotApproved = @($generated | ForEach-Object { $_.path })
    releaseSigningAuthorized = $false
  }
}
New-Item -ItemType Directory -Path (Split-Path -Parent $outputFullPath) -Force | Out-Null
Set-Content -LiteralPath $outputFullPath -Value ($report | ConvertTo-Json -Depth 8) -Encoding UTF8
$counts = $fileArray | Group-Object classification | Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Count)" }
Write-Output ("Inventory written: {0}; files={1}; signable={2}; {3}" -f $outputFullPath, $report.totalFiles, $report.signableFiles, ($counts -join '; '))
