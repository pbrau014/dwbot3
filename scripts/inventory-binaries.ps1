param(
  [Parameter(Mandatory=$true)][string]$Root,
  [string]$OutputPath = ''
)

$ErrorActionPreference = 'Stop'
$binaryExtensions = @('.exe', '.dll', '.pyd', '.sys', '.ocx')
$powershellExtensions = @('.ps1', '.psm1', '.psd1')
$scriptExtensions = @('.bat', '.cmd', '.js', '.cjs', '.mjs', '.vbs', '.wsf', '.py')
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

$files = New-Object 'System.Collections.Generic.List[object]'
Get-ChildItem -LiteralPath $rootPath -Recurse -File -Force | Sort-Object FullName | ForEach-Object {
  $file = $_
  $extension = $file.Extension.ToLowerInvariant()
  if (($binaryExtensions -notcontains $extension) -and ($powershellExtensions -notcontains $extension) -and ($scriptExtensions -notcontains $extension)) { return }
  if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Refusing to inventory a linked file: $($file.FullName)" }
  $relative = $file.FullName.Substring($rootPath.TrimEnd('\').Length + 1).Replace('\', '/')
  $signatureStatus = 'HashOnly'
  $signerSubject = $null
  $timestampSubject = $null
  $kind = if ($binaryExtensions -contains $extension) { 'binary' } elseif ($powershellExtensions -contains $extension) { 'powershell-script' } else { 'script-or-command-file' }
  $authenticodeSupported = ($binaryExtensions -contains $extension) -or ($powershellExtensions -contains $extension)
  if ($authenticodeSupported) {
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
New-Item -ItemType Directory -Path (Split-Path -Parent $outputFullPath) -Force | Out-Null
Set-Content -LiteralPath $outputFullPath -Value ($report | ConvertTo-Json -Depth 8) -Encoding UTF8
$counts = $fileArray | Group-Object classification | Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Count)" }
Write-Output ("Inventory written: {0}; files={1}; signable={2}; {3}" -f $outputFullPath, $report.totalFiles, $report.signableFiles, ($counts -join '; '))
