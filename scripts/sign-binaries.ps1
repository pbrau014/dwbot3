param(
  [Parameter(Mandatory=$true)][string]$StagePath,
  [string]$SignToolPath = '',
  [string]$CertificateThumbprint = '',
  [ValidateSet('CurrentUser','LocalMachine')][string]$CertificateStoreLocation = 'CurrentUser',
  [string]$ArtifactSigningLibrary = '',
  [string]$ArtifactSigningMetadata = '',
  [string]$TimestampUrl = 'http://timestamp.digicert.com',
  [switch]$LocalDevelopmentSigning,
  [ValidateRange(1,8)][int]$RetryCount = 3,
  [ValidateRange(1,100)][int]$BatchSize = 20
)

$ErrorActionPreference = 'Stop'
$stage = [IO.Path]::GetFullPath($StagePath)
$stageManifestPath = Join-Path $stage 'application-stage-manifest.json'
if (-not (Test-Path -LiteralPath $stageManifestPath -PathType Leaf)) { throw 'Application stage manifest was not found.' }
if ([string]::IsNullOrWhiteSpace($TimestampUrl) -or $TimestampUrl -notmatch '^https?://') { throw 'Provide an RFC 3161 timestamp URL using HTTP or HTTPS.' }
$artifactMode = -not [string]::IsNullOrWhiteSpace($ArtifactSigningLibrary) -or -not [string]::IsNullOrWhiteSpace($ArtifactSigningMetadata)
if ($artifactMode -and ([string]::IsNullOrWhiteSpace($ArtifactSigningLibrary) -or [string]::IsNullOrWhiteSpace($ArtifactSigningMetadata))) {
  throw 'Microsoft Artifact Signing requires both -ArtifactSigningLibrary and -ArtifactSigningMetadata.'
}
if ($LocalDevelopmentSigning -and ($artifactMode -or $CertificateStoreLocation -ne 'CurrentUser')) { throw 'Local development signing only supports a certificate in CurrentUser\My.' }
if (-not $artifactMode -and [string]::IsNullOrWhiteSpace($CertificateThumbprint)) { throw 'Provide -CertificateThumbprint or both Artifact Signing parameters.' }
if ([string]::IsNullOrWhiteSpace($SignToolPath)) {
  $found = Get-Command signtool.exe -ErrorAction SilentlyContinue
  if ($found) { $SignToolPath = $found.Source }
}
if ([string]::IsNullOrWhiteSpace($SignToolPath) -or -not (Test-Path -LiteralPath $SignToolPath -PathType Leaf)) {
  throw 'signtool.exe was not found. Install the Windows SDK signing tools or provide -SignToolPath.'
}
$signtool = [IO.Path]::GetFullPath($SignToolPath)
$manifest = Get-Content -LiteralPath $stageManifestPath -Raw | ConvertFrom-Json
if ($manifest.packageKind -ne 'windows-application-stage' -or $manifest.fullInstallerBuilt -ne $false) { throw 'Signing input must be an application stage, never an installer or arbitrary directory.' }
if (-not $manifest.PSObject.Properties['signing']) { $manifest | Add-Member -NotePropertyName signing -NotePropertyValue $null }
$relativeRoot = $stage.TrimEnd('\') + '\'
$script:signArguments = @('sign','/fd','SHA256','/d','DWBOT Application')
if (-not $LocalDevelopmentSigning) { $script:signArguments += @('/tr',$TimestampUrl,'/td','SHA256') }
if ($artifactMode) {
  foreach ($path in @($ArtifactSigningLibrary,$ArtifactSigningMetadata)) { if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Artifact Signing input file not found: $path" } }
  $script:signArguments += @('/dlib',[IO.Path]::GetFullPath($ArtifactSigningLibrary),'/dmdf',[IO.Path]::GetFullPath($ArtifactSigningMetadata))
} else {
  $thumbprint = ($CertificateThumbprint -replace '\s','').ToUpperInvariant()
  if ($thumbprint -notmatch '^[A-F0-9]{40,64}$') { throw 'Certificate thumbprint must be a 40- or 64-digit hexadecimal value.' }
  $script:signArguments += @('/sha1',$thumbprint,'/s','My')
  if ($CertificateStoreLocation -eq 'LocalMachine') { $script:signArguments += '/sm' }
  $certificateStorePath = if ($CertificateStoreLocation -eq 'LocalMachine') { 'Cert:\LocalMachine\My' } else { 'Cert:\CurrentUser\My' }
  $certificate = Get-ChildItem -Path $certificateStorePath |
    Where-Object { $_.Thumbprint -eq $thumbprint -and $_.HasPrivateKey } | Select-Object -First 1
  if (-not $certificate) { throw 'The requested code-signing certificate with an accessible private key was not found in the selected certificate store.' }
  if (-not ($certificate.EnhancedKeyUsageList | Where-Object { [string]$_.ObjectId -eq '1.3.6.1.5.5.7.3.3' })) { throw 'The selected certificate does not include the Code Signing EKU.' }
  if ($LocalDevelopmentSigning -and ($certificate.Subject -ne 'CN=DWBOT Local Development Code Signing' -or $certificate.Subject -ne $certificate.Issuer)) {
    throw 'Local development mode accepts only the expected self-signed DWBOT development certificate.'
  }
}

function Test-TrustedSignature([string]$Path) {
  try { return (Get-AuthenticodeSignature -LiteralPath $Path -ErrorAction Stop).Status -eq 'Valid' }
  catch { return $false }
}
function Invoke-SignBatch([string[]]$Paths) {
  for ($attempt = 0; $attempt -le $RetryCount; $attempt++) {
    $pending = @($Paths | Where-Object { -not (Test-TrustedSignature $_) })
    if ($pending.Count -eq 0) { return }
    $signToolArguments = @($script:signArguments) + $pending
    $output = & $signtool @signToolArguments 2>&1
    if ($LASTEXITCODE -eq 0) {
      $invalid = @($pending | Where-Object { -not (Test-TrustedSignature $_) })
      if ($invalid.Count -eq 0) { return }
      $output = @($output) + @('SignTool returned success but the trust chain did not validate for: ' + ($invalid -join ', '))
    }
    if ($attempt -ge $RetryCount) { throw ('Signing failed after {0} attempts: {1}' -f ($attempt + 1),($output -join ' ')) }
    Start-Sleep -Seconds ([Math]::Min(30,[Math]::Pow(2,$attempt)))
  }
}

$candidateExtensions = @('.exe','.dll','.pyd','.sys','.ocx','.ps1','.psm1','.psd1')
$allFiles = @(Get-ChildItem -LiteralPath $stage -Recurse -File -Force | Sort-Object FullName)
$manifestByPath = @{}
foreach ($entry in $manifest.files) { $manifestByPath[[string]$entry.path.Replace('\','/')] = $entry }
$candidatePaths = New-Object 'System.Collections.Generic.List[string]'
foreach ($file in $allFiles) {
  if ($candidateExtensions -notcontains $file.Extension.ToLowerInvariant()) { continue }
  $relative = $file.FullName.Substring($relativeRoot.Length).Replace('\','/')
  if (-not $manifestByPath.ContainsKey($relative)) { throw "Signable file is not in the stage manifest: $relative" }
  $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
  if ($signature.Status -eq 'Valid') { continue }
  if ($signature.Status -ne 'NotSigned') { throw "Refusing to overwrite a file with an invalid or untrusted signature ($($signature.Status)): $relative" }
  $candidatePaths.Add($file.FullName)
}
for ($offset = 0; $offset -lt $candidatePaths.Count; $offset += $BatchSize) {
  $count = [Math]::Min($BatchSize, $candidatePaths.Count - $offset)
  $batch = @($candidatePaths.GetRange($offset,$count))
  Invoke-SignBatch $batch
}

$unsigned = New-Object 'System.Collections.Generic.List[string]'
$signedByUs = New-Object 'System.Collections.Generic.List[string]'
foreach ($file in $allFiles) {
  if ($candidateExtensions -notcontains $file.Extension.ToLowerInvariant()) { continue }
  $relative = $file.FullName.Substring($relativeRoot.Length).Replace('\','/')
  $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
  if ($signature.Status -ne 'Valid') { $unsigned.Add($relative); continue }
  if ($candidatePaths -contains $file.FullName) {
    if (-not $LocalDevelopmentSigning -and -not $signature.TimeStamperCertificate) { throw "A newly signed file has no trusted timestamp: $relative" }
    $verify = & $signtool verify /pa /v $file.FullName 2>&1
    if ($LASTEXITCODE -ne 0) { throw "SignTool verification failed for $relative`: $($verify -join ' ')" }
    $signedByUs.Add($relative)
  }
}
if ($unsigned.Count -gt 0) { throw ('Unsigned or untrusted Authenticode files remain: ' + ($unsigned -join ', ')) }

foreach ($entry in $manifest.files) {
  $relative = ([string]$entry.path).Replace('/','\')
  $path = [IO.Path]::GetFullPath((Join-Path $stage $relative))
  if (-not $path.StartsWith($relativeRoot,[StringComparison]::OrdinalIgnoreCase)) { throw "Manifest path escapes stage: $relative" }
  $entry.sha256 = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
  $entry.bytes = [long](Get-Item -LiteralPath $path).Length
}
$manifest.signed = $true
$manifest.signing = [ordered]@{
  channel = if ($LocalDevelopmentSigning) { 'local-development' } else { 'publisher-release' }
  productionQualified = -not $LocalDevelopmentSigning
  signedAt = [DateTime]::UtcNow.ToString('o')
  digestAlgorithm = 'SHA256'
  timestampProtocol = if ($LocalDevelopmentSigning) { 'none-self-signed-development-only' } else { 'RFC3161' }
  timestampUrl = if ($LocalDevelopmentSigning) { $null } else { $TimestampUrl }
  publisherCertificateThumbprint = if ($artifactMode) { 'provided-by-artifact-signing-service' } else { $thumbprint }
  signedFiles = $signedByUs.Count
  thirdPartyUnsignedFilesArePublisherSigned = [bool](-not $LocalDevelopmentSigning)
}
Set-Content -LiteralPath $stageManifestPath -Value ($manifest | ConvertTo-Json -Depth 20) -Encoding UTF8
$inventoryPath = Join-Path (Split-Path -Parent $stage) ((Split-Path -Leaf $stage) + '.signing-inventory.json')
& (Join-Path $PSScriptRoot 'inventory-binaries.ps1') -Root $stage -OutputPath $inventoryPath
Write-Output ("Signed and verified {0} previously unsigned files. Stage manifest hashes updated. Inventory: {1}" -f $signedByUs.Count,$inventoryPath)
