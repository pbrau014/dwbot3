[CmdletBinding()]
param(
  [string]$Subject = 'CN=DWBOT Local Development Code Signing',
  [string]$SecretDirectory = ''
)

$ErrorActionPreference = 'Stop'
Import-Module PKI -ErrorAction Stop
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ([string]::IsNullOrWhiteSpace($SecretDirectory)) { $SecretDirectory = Join-Path $projectRoot 'secrets' }
$secretRoot = [IO.Path]::GetFullPath($SecretDirectory)
if (-not (Test-Path -LiteralPath $secretRoot -PathType Container)) { New-Item -ItemType Directory -Path $secretRoot -Force | Out-Null }
$pfxPath = Join-Path $secretRoot 'dev-signing.pfx'
$cerPath = Join-Path $secretRoot 'dev-signing.cer'
$passwordPath = Join-Path $secretRoot 'dev-signing-password.dpapi'

$certificate = Get-ChildItem Cert:\CurrentUser\My -ErrorAction Stop |
  Where-Object {
    $hasCodeSigningEku = @($_.EnhancedKeyUsageList | Where-Object { [string]$_.ObjectId -eq '1.3.6.1.5.5.7.3.3' }).Count -gt 0
    $_.Subject -eq $Subject -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) -and $hasCodeSigningEku
  } |
  Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $certificate) {
  $certificate = New-SelfSignedCertificate -Type CodeSigningCert -Subject $Subject `
    -CertStoreLocation Cert:\CurrentUser\My -KeyAlgorithm RSA -KeyLength 3072 `
    -HashAlgorithm SHA256 -KeyExportPolicy Exportable -NotAfter (Get-Date).AddYears(2) `
    -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3')
}
if (-not $certificate.HasPrivateKey -or $certificate.Subject -ne $certificate.Issuer) { throw 'Expected a locally held self-signed code-signing certificate.' }
if (-not ($certificate.EnhancedKeyUsageList | Where-Object { [string]$_.ObjectId -eq '1.3.6.1.5.5.7.3.3' })) { throw 'Generated certificate lacks the Code Signing EKU.' }

$random = New-Object byte[] 48
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($random) } finally { $rng.Dispose() }
$passwordText = [Convert]::ToBase64String($random)
[Array]::Clear($random, 0, $random.Length)
$securePassword = ConvertTo-SecureString -String $passwordText -AsPlainText -Force
$passwordText = $null
try {
  Export-PfxCertificate -Cert $certificate -FilePath $pfxPath -Password $securePassword -Force | Out-Null
  Export-Certificate -Cert $certificate -FilePath $cerPath -Type CERT -Force | Out-Null
  $protectedPassword = ConvertFrom-SecureString -SecureString $securePassword
  [IO.File]::WriteAllText($passwordPath, $protectedPassword, [Text.Encoding]::ASCII)
} finally { $securePassword.Dispose() }

foreach ($storePath in @('Cert:\CurrentUser\Root', 'Cert:\CurrentUser\TrustedPeople')) {
  $existing = Get-ChildItem $storePath -ErrorAction Stop | Where-Object Thumbprint -eq $certificate.Thumbprint | Select-Object -First 1
  if (-not $existing) { Import-Certificate -FilePath $cerPath -CertStoreLocation $storePath | Out-Null }
}

Write-Output ([pscustomobject]@{
  Subject = $certificate.Subject
  Thumbprint = $certificate.Thumbprint
  NotAfter = $certificate.NotAfter.ToUniversalTime().ToString('o')
  PfxPath = $pfxPath
  PublicCertificatePath = $cerPath
  PasswordProtection = 'DPAPI; current Windows user and device only'
  TrustScope = 'CurrentUser Root and TrustedPeople only'
  Warning = 'Development only. This self-signed certificate is not a publicly trusted publisher identity and does not qualify an app for Smart App Control.'
} | ConvertTo-Json -Compress)
