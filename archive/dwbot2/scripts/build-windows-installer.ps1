param(
  [Parameter(Mandatory=$true)][string]$StagePath,
  [string]$OutputDirectory='',
  [string]$CompilerPath='',
  [switch]$Release,
  [switch]$PrepareExternalSigning,
  [switch]$ReconcileExternalSigning,
  [switch]$AssembleExternalInstaller,
  [switch]$PreviewExternalInstaller,
  [switch]$FinalizeExternalInstaller,
  [string]$UnsignedInstallerPath='',
  [string]$SignedInstallerPath='',
  [string]$ExpectedInstallerManifestSha256='',
  [string]$UnsignedSigningInput='',
  [string]$SignedSigningInput='',
  [string]$ExpectedSigningInputManifestSha256='',
  [string]$ExpectedSignerCertificateSha256='',
  [string]$SignToolPath='',
  [string]$CertificateThumbprint='',
  [ValidateSet('CurrentUser','LocalMachine')][string]$CertificateStoreLocation='CurrentUser',
  [string]$ArtifactSigningLibrary='',
  [string]$ArtifactSigningMetadata='',
  [string]$TimestampUrl='http://timestamp.digicert.com'
)
$ErrorActionPreference='Stop'
if($PrepareExternalSigning -and ($Release -or [string]::IsNullOrWhiteSpace($OutputDirectory))){ throw 'External signing preparation requires its own explicit output directory and cannot be combined with -Release.' }
if($ReconcileExternalSigning -and ($Release -or $PrepareExternalSigning -or [string]::IsNullOrWhiteSpace($OutputDirectory))){
  throw 'Reconciliation requires a separate output directory and cannot build a release.'
}
if($AssembleExternalInstaller -or $PreviewExternalInstaller){
  if($Release -or $PrepareExternalSigning -or $ReconcileExternalSigning -or ($AssembleExternalInstaller -and $PreviewExternalInstaller) -or [string]::IsNullOrWhiteSpace($OutputDirectory)){
    throw 'External installer assembly and preview require a separate explicit output directory and cannot be combined with other build modes.'
  }
}
if($FinalizeExternalInstaller){
  if($Release -or $PrepareExternalSigning -or $ReconcileExternalSigning -or $AssembleExternalInstaller -or $PreviewExternalInstaller -or
      [string]::IsNullOrWhiteSpace($OutputDirectory) -or $UnsignedSigningInput -or $SignedSigningInput -or $ExpectedSigningInputManifestSha256){
    throw 'Finalization requires its own explicit output directory and cannot be combined with other build or reconciliation modes.'
  }
}elseif($UnsignedInstallerPath -or $SignedInstallerPath -or $ExpectedInstallerManifestSha256){
  throw 'Installer finalization parameters require -FinalizeExternalInstaller.'
}
if(-not ($ReconcileExternalSigning -or $AssembleExternalInstaller -or $FinalizeExternalInstaller) -and ($UnsignedSigningInput -or $SignedSigningInput -or $ExpectedSigningInputManifestSha256 -or $ExpectedSignerCertificateSha256)){
  throw 'Reconciliation parameters require -ReconcileExternalSigning or -AssembleExternalInstaller; signer pin is also accepted for finalization.'
}
function Get-Sha256([string]$Path){
  $stream=[IO.File]::OpenRead($Path)
  try { $sha=[Security.Cryptography.SHA256]::Create(); try { ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant() } finally { $sha.Dispose() } }
  finally { $stream.Dispose() }
}
function Get-PeSigningLayout([byte[]]$Bytes){
  if($Bytes.Length -lt 512 -or [BitConverter]::ToUInt16($Bytes,0) -ne 0x5a4d){ throw 'Expected a Windows PE installer.' }
  $pe=[long][BitConverter]::ToUInt32($Bytes,60)
  if($pe -lt 64 -or $pe+24 -gt $Bytes.Length -or [BitConverter]::ToUInt32($Bytes,[int]$pe) -ne 0x4550 -or [BitConverter]::ToUInt16($Bytes,[int]($pe+4)) -ne 0x8664){ throw 'Expected a valid x64 PE header.' }
  $optional=$pe+24
  $optionalSize=[BitConverter]::ToUInt16($Bytes,[int]($pe+20))
  if($optionalSize -lt 152 -or $optional+$optionalSize -gt $Bytes.Length -or [BitConverter]::ToUInt16($Bytes,[int]$optional) -ne 0x20b -or [BitConverter]::ToUInt32($Bytes,[int]($optional+108)) -lt 5){ throw 'PE32+ signing directory is absent or malformed.' }
  $security=[int]($optional+144)
  $offset=[long][BitConverter]::ToUInt32($Bytes,$security)
  $size=[long][BitConverter]::ToUInt32($Bytes,($security+4))
  if(($offset -eq 0) -ne ($size -eq 0)){ throw 'Inconsistent PE certificate table.' }
  if($size -ne 0){
    if($offset % 8 -ne 0 -or $size -lt 8 -or $size % 8 -ne 0 -or $offset -lt $optional+$optionalSize -or $offset+$size -ne $Bytes.Length){ throw 'Invalid appended PE certificate table.' }
    $length=[long][BitConverter]::ToUInt32($Bytes,[int]$offset)
    if($length -lt 8 -or $length -gt $size -or $size-$length -gt 7 -or [BitConverter]::ToUInt16($Bytes,[int]($offset+4)) -ne 0x200 -or [BitConverter]::ToUInt16($Bytes,[int]($offset+6)) -ne 2){ throw 'Expected one PKCS#7 WIN_CERTIFICATE entry.' }
    for($i=$offset+$length;$i -lt $Bytes.Length;$i++){ if($Bytes[[int]$i] -ne 0){ throw 'Nonzero certificate alignment padding.' } }
  }
  return [pscustomobject]@{checksum=[int]($optional+64);security=$security;certificateOffset=$offset;certificateSize=$size}
}
function Assert-RegularSigningFile([string]$Path){
  $item=Get-Item -LiteralPath $Path -Force
  if($item -isnot [IO.FileInfo] -or -not $item.Exists -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){ throw 'Signing input must be an existing non-linked file.' }
  for($parent=$item.Directory;$null -ne $parent;$parent=$parent.Parent){
    if(($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){ throw 'Signing input may not have linked directory ancestors.' }
  }
  return $item
}
function Assert-InstallerSigningBytes([string]$UnsignedPath,[string]$SignedPath,[string]$UnsignedHash){
  $unsignedFile=Assert-RegularSigningFile $UnsignedPath
  $signedFile=Assert-RegularSigningFile $SignedPath
  if($unsignedFile.Length -gt 512MB -or $signedFile.Length -gt 513MB){ throw 'Installer exceeds signing comparison size limit.' }
  $unsigned=[IO.File]::ReadAllBytes($unsignedFile.FullName)
  $signed=[IO.File]::ReadAllBytes($signedFile.FullName)
  $algorithm=[Security.Cryptography.SHA256]::Create()
  try{
    $actual=([BitConverter]::ToString($algorithm.ComputeHash($unsigned))).Replace('-','').ToLowerInvariant()
    if($actual -cne $UnsignedHash){ throw 'Unsigned installer differs from its independently pinned manifest.' }
    $signedHash=([BitConverter]::ToString($algorithm.ComputeHash($signed))).Replace('-','').ToLowerInvariant()
    $a=Get-PeSigningLayout $unsigned
    $b=Get-PeSigningLayout $signed
    if($a.certificateSize -ne 0 -or $b.certificateSize -eq 0 -or $a.checksum -ne $b.checksum -or $a.security -ne $b.security -or
        $b.certificateOffset -lt $unsigned.Length -or $b.certificateOffset-$unsigned.Length -gt 7 -or $b.certificateSize -gt 1MB){ throw 'Unexpected PE signing transformation.' }
    for($i=$unsigned.Length;$i -lt $b.certificateOffset;$i++){ if($signed[$i] -ne 0){ throw 'Nonzero padding preceding installer signature.' } }
    [Array]::Clear($unsigned,$a.checksum,4)
    [Array]::Clear($signed,$b.checksum,4)
    [Array]::Clear($unsigned,$a.security,8)
    [Array]::Clear($signed,$b.security,8)
    $originalDigest=([BitConverter]::ToString($algorithm.ComputeHash($unsigned))).Replace('-','').ToLowerInvariant()
    $returnedDigest=([BitConverter]::ToString($algorithm.ComputeHash($signed,0,$unsigned.Length))).Replace('-','').ToLowerInvariant()
    if($originalDigest -cne $returnedDigest){ throw 'Installer code or embedded resources changed during signing.' }
    return $signedHash
  }finally{ $algorithm.Dispose() }
}
function Assert-EmbeddedPayload([string]$Archive,[object]$Manifest,[string]$ManifestHash){
  $expected=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
  foreach($entry in $Manifest.files){ $expected.Add([string]$entry.path,$entry) }
  $expected.Add('application-stage-manifest.json',[pscustomobject]@{sha256=$ManifestHash;bytes=$null})
  $zip=[IO.Compression.ZipFile]::OpenRead($Archive)
  try{
    $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach($entry in $zip.Entries){
      $relative=$entry.FullName.Replace('\','/')
      if($relative.EndsWith('/') -and $entry.Length -eq 0){ continue }
      if(-not $seen.Add($relative) -or -not $expected.ContainsKey($relative)){ throw 'Payload ZIP contains a duplicate or unmanifested file.' }
      $record=$expected[$relative]
      if($null -ne $record.bytes -and [long]$record.bytes -ne $entry.Length){ throw 'Payload ZIP file length differs from its manifest.' }
      $stream=$entry.Open()
      try{
        $algorithm=[Security.Cryptography.SHA256]::Create()
        try{ $digest=([BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-','').ToLowerInvariant() }finally{ $algorithm.Dispose() }
      }finally{ $stream.Dispose() }
      if($digest -cne $record.sha256){ throw ('Payload ZIP hash differs from its manifest: '+$relative) }
    }
    if($seen.Count -ne $expected.Count){ throw 'Payload ZIP omits a manifest file.' }
  }finally{ $zip.Dispose() }
}
function Assert-RegularTree([string]$Root){
  $item=Get-Item -LiteralPath $Root -Force
  if($item -isnot [IO.DirectoryInfo] -or -not $item.Exists){ throw 'Expected an existing directory.' }
  for($parent=$item; $null -ne $parent; $parent=$parent.Parent){
    if(($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){ throw ('Signing paths may not use linked directories: '+$parent.FullName) }
  }
  foreach($child in Get-ChildItem -LiteralPath $Root -Recurse -Force){
    if(($child.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){ throw 'Signing inputs may not contain links.' }
  }
}
function Assert-SigningScript([string]$UnsignedPath,[string]$SignedPath,[string]$UnsignedHash,[string]$CertificateHash,[string]$Verifier){
  if((Get-Item -LiteralPath $SignedPath).Length -gt 4MB){ throw 'Signed script exceeds reconciliation size limit.' }
  $utf8=[Text.UTF8Encoding]::new($false,$true)
  $unsignedBytes=[IO.File]::ReadAllBytes($UnsignedPath)
  $signedBytes=[IO.File]::ReadAllBytes($SignedPath)
  $contentHasher=[Security.Cryptography.SHA256]::Create()
  try {
    $actualUnsignedHash=([BitConverter]::ToString($contentHasher.ComputeHash($unsignedBytes))).Replace('-','').ToLowerInvariant()
    $originalSignedHash=([BitConverter]::ToString($contentHasher.ComputeHash($signedBytes))).Replace('-','').ToLowerInvariant()
  } finally { $contentHasher.Dispose() }
  if($actualUnsignedHash -cne $UnsignedHash){ throw 'Unsigned script bytes no longer match their pinned digest.' }
  $unsignedText=$utf8.GetString($unsignedBytes)
  $signedText=$utf8.GetString($signedBytes)
  $blocks=[regex]::Matches($signedText,'(?m)^# SIG # Begin signature block\r?\n(?:# [A-Za-z0-9+/=]+\r?\n)+# SIG # End signature block(?:\r?\n)?\z')
  if($blocks.Count -ne 1 -or $unsignedText -match '(?m)^# SIG # (?:Begin|End) signature block\r?$'){ throw 'Expected one final Authenticode block and an unsigned original.' }
  $prefix=$signedText.Substring(0,$blocks[0].Index)
  $lf=[string][char]10
  $crlf=([string][char]13)+$lf
  if(-not ($prefix.Equals($unsignedText,[StringComparison]::Ordinal) -or $prefix.Equals(($unsignedText+$crlf),[StringComparison]::Ordinal) -or $prefix.Equals(($unsignedText+$lf),[StringComparison]::Ordinal))){
    throw ('Signed script content differs from its original: '+(Split-Path -Leaf $SignedPath))
  }
  $signature=Get-AuthenticodeSignature -LiteralPath $SignedPath
  if($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate -or -not $signature.TimeStamperCertificate -or $signature.SignerCertificate.Subject -eq $signature.SignerCertificate.Issuer){ throw 'Expected a trusted, timestamped, non-self-issued Authenticode signature.' }
  $algorithm=[Security.Cryptography.SHA256]::Create()
  try { $actual=([BitConverter]::ToString($algorithm.ComputeHash($signature.SignerCertificate.RawData))).Replace('-','').ToLowerInvariant() }
  finally { $algorithm.Dispose() }
  if($actual -cne $CertificateHash){ throw 'External signer certificate differs from the independently supplied SHA-256 pin.' }
  if(-not ($signature.SignerCertificate.EnhancedKeyUsageList | Where-Object { [string]$_.ObjectId -eq '1.3.6.1.5.5.7.3.3' })){ throw 'External signer lacks Code Signing EKU.' }
  $verification=& $Verifier verify /pa /all /v /tw $SignedPath 2>&1
  if($LASTEXITCODE -ne 0){ throw ('External signature verification failed: '+($verification -join ' ')) }
  $tokens=$null
  $parseErrors=$null
  $null=[System.Management.Automation.Language.Parser]::ParseFile($SignedPath,[ref]$tokens,[ref]$parseErrors)
  if($parseErrors.Count -gt 0){ throw 'Signed script failed syntax parsing.' }
  if((Get-Sha256 $SignedPath) -cne $originalSignedHash){ throw 'Signed script bytes changed during signature verification.' }
  return $originalSignedHash
}
function Invoke-ReleaseSign([string]$Path,[string[]]$SignerArguments){
  for($attempt=0;$attempt -lt 4;$attempt++){
    $signCommandArguments=@('sign')+@($SignerArguments)+@($Path)
    $output=& $script:signtool @signCommandArguments 2>&1
    if($LASTEXITCODE -eq 0){
      $signature=Get-AuthenticodeSignature -LiteralPath $Path
      if($signature.Status -eq 'Valid' -and $signature.TimeStamperCertificate){
        $verify=& $script:signtool verify /pa /v $Path 2>&1
        if($LASTEXITCODE -eq 0){ return }
        $output=@($output)+@($verify)
      }
    }
    if($attempt -eq 3){ throw ('Code signing/verification failed for '+(Split-Path -Leaf $Path)+': '+($output -join ' ')) }
    Start-Sleep -Seconds ([Math]::Min(30,[Math]::Pow(2,$attempt)))
  }
}
function New-ProductionInstallerScripts([string]$InstallSource,[string]$UninstallSource,[string]$WorkDirectory){
  $installText=Get-Content -LiteralPath $InstallSource -Raw
  $installParamReplacement=@'
param(
  [Parameter(Mandatory=$true)][string]$PayloadArchive,
  [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'Programs\DWBOT'),
  [Parameter(Mandatory=$true)][string]$LogPath
)
'@
  $installText=[regex]::Replace($installText,'(?ms)^param\(\r?\n.*?^\)\r?\n',($installParamReplacement+"`r`n"))
  $installText=[regex]::Replace($installText,'(?ms)^\$registrySoftwareRoot=''HKCU:\\Software''\r?\nif\(\$TestRegistrySoftwareRoot\)\{.*?^\$desktopPath=if\(\$TestDesktopPath\).*?\r?\n',"`$registrySoftwareRoot='HKCU:\Software'`r`n`$desktopPath=[Environment]::GetFolderPath('Desktop')`r`n")
  $installText=$installText.Replace('if(-not $SkipFirstLaunch){','if($true){')
  if($installText -match 'TestRegistrySoftwareRoot|TestDesktopPath|TestAutoStartChoice|SkipFirstLaunch'){ throw 'Production installer transformation left a test-only parameter in the install script.' }

  $uninstallText=Get-Content -LiteralPath $UninstallSource -Raw
  $uninstallText=[regex]::Replace($uninstallText,'(?ms)^param\(\r?\n.*?^\)\r?\n',"param()`r`n")
  $uninstallText=[regex]::Replace($uninstallText,'(?ms)^\$registrySoftwareRoot=''HKCU:\\Software''\r?\nif\(\$TestRegistrySoftwareRoot\)\{.*?^Add-Type -AssemblyName System\.Windows\.Forms\r?\n',"`$registrySoftwareRoot='HKCU:\Software'`r`nAdd-Type -AssemblyName System.Windows.Forms`r`n")
  $uninstallText=[regex]::Replace($uninstallText,'(?m)^\$choice=if\(\$TestChoice.*\r?\n',"`$choice=[Windows.Forms.MessageBox]::Show('Remove DWBOT program files, local event data, and managed backups? Choose No to remove program files only. Backups saved outside the default DWBOT folder are kept.','Uninstall DWBOT',[Windows.Forms.MessageBoxButtons]::YesNoCancel,[Windows.Forms.MessageBoxIcon]::Warning)`r`n")
  $uninstallText=[regex]::Replace($uninstallText,'(?m)^\$desktopDirectory=if\(\$TestDesktopPath\).*\r?\n',"`$desktopDirectory=[Environment]::GetFolderPath('Desktop')`r`n")
  $uninstallText=$uninstallText.Replace('if(-not $TestChoice){','if($true){')
  if($uninstallText -match 'TestRegistrySoftwareRoot|TestDesktopPath|TestChoice'){ throw 'Production installer transformation left a test-only parameter in the uninstall script.' }
  $installOut=Join-Path $WorkDirectory 'install-dwbot.release.ps1'
  $uninstallOut=Join-Path $WorkDirectory 'uninstall-dwbot.release.ps1'
  Set-Content -LiteralPath $installOut -Value $installText -Encoding UTF8
  Set-Content -LiteralPath $uninstallOut -Value $uninstallText -Encoding UTF8
  foreach($scriptPath in @($installOut,$uninstallOut)){
    $tokens=$null
    $parseErrors=$null
    $null=[System.Management.Automation.Language.Parser]::ParseFile($scriptPath,[ref]$tokens,[ref]$parseErrors)
    if($parseErrors.Count -gt 0){ throw ('Production installer support script failed PowerShell parsing: '+(Split-Path -Leaf $scriptPath)) }
  }
  return @($installOut,$uninstallOut)
}
$script:signtool=''
$script:signerArguments=@()
$projectRoot=[IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$stage=[IO.Path]::GetFullPath($StagePath)
if([string]::IsNullOrWhiteSpace($OutputDirectory)){ $OutputDirectory=Join-Path $projectRoot 'packaging\windows\dist' }
$out=[IO.Path]::GetFullPath($OutputDirectory)
$manifestPath=Join-Path $stage 'application-stage-manifest.json'
if(-not (Test-Path -LiteralPath $stage -PathType Container)){ throw 'Application stage folder was not found.' }
if(-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)){ throw 'Application stage manifest was not found.' }
if($PrepareExternalSigning -or $ReconcileExternalSigning -or $AssembleExternalInstaller -or $PreviewExternalInstaller -or $FinalizeExternalInstaller){ Assert-RegularTree $stage }
$manifest=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if($manifest.packageKind -ne 'windows-application-stage' -or $manifest.fullInstallerBuilt -ne $false){ throw 'Input must be an application stage, not an installer or arbitrary package.' }
if($PrepareExternalSigning -or $ReconcileExternalSigning -or $AssembleExternalInstaller -or $PreviewExternalInstaller -or $FinalizeExternalInstaller){
  $git=Get-Command git.exe -ErrorAction Stop
  $head=((& $git.Source -C $projectRoot rev-parse --verify HEAD 2>$null) -join '').Trim().ToLowerInvariant()
  if($LASTEXITCODE -ne 0 -or $head -cnotmatch '^[a-f0-9]{40,64}$' -or $manifest.sourceRevision.commitId -cne $head -or $manifest.sourceRevision.worktreeDirty -ne $false){
    throw 'External installer modes require a stage from the exact clean source revision.'
  }
  $dirty=((& $git.Source -C $projectRoot status --porcelain --untracked-files=normal 2>$null) -join '').Trim()
  if($LASTEXITCODE -ne 0 -or $dirty){ throw 'External installer modes require a clean source checkout.' }
}
if($Release){
  if($manifest.signed -ne $true){ throw 'Release packaging requires scripts/sign-binaries.ps1 to sign and update the application stage first.' }
  if($manifest.signing.productionQualified -ne $true -or $manifest.signing.channel -eq 'local-development'){ throw 'A self-signed local development stage cannot be used to build a production release.' }
  if($manifest.productionBuildGuards.syntheticTestModeEnabled -ne $false){ throw 'Release packaging refuses an application stage that can enable synthetic test mode.' }
  if([string]::IsNullOrWhiteSpace($TimestampUrl) -or $TimestampUrl -notmatch '^https?://'){ throw 'Release signing requires an RFC 3161 timestamp URL.' }
  if([string]::IsNullOrWhiteSpace($SignToolPath)){
    $signToolCommand=Get-Command signtool.exe -ErrorAction SilentlyContinue
    if($signToolCommand){ $SignToolPath=$signToolCommand.Source }
  }
  if([string]::IsNullOrWhiteSpace($SignToolPath) -or -not (Test-Path -LiteralPath $SignToolPath -PathType Leaf)){ throw 'Release packaging requires signtool.exe. Install the Windows SDK signing tools or pass -SignToolPath.' }
  $script:signtool=[IO.Path]::GetFullPath($SignToolPath)
  $artifactMode=(-not [string]::IsNullOrWhiteSpace($ArtifactSigningLibrary) -or -not [string]::IsNullOrWhiteSpace($ArtifactSigningMetadata))
  if($artifactMode -and ([string]::IsNullOrWhiteSpace($ArtifactSigningLibrary) -or [string]::IsNullOrWhiteSpace($ArtifactSigningMetadata))){ throw 'Artifact Signing requires both -ArtifactSigningLibrary and -ArtifactSigningMetadata.' }
  $script:signerArguments=@('/fd','SHA256','/tr',$TimestampUrl,'/td','SHA256','/d','DWBOT Application')
  if($artifactMode){
    foreach($path in @($ArtifactSigningLibrary,$ArtifactSigningMetadata)){ if(-not (Test-Path -LiteralPath $path -PathType Leaf)){ throw "Artifact Signing input file not found: $path" } }
    $script:signerArguments+=@('/dlib',[IO.Path]::GetFullPath($ArtifactSigningLibrary),'/dmdf',[IO.Path]::GetFullPath($ArtifactSigningMetadata))
  } else {
    $thumbprint=($CertificateThumbprint -replace '\s','').ToUpperInvariant()
    if($thumbprint -notmatch '^[A-F0-9]{40,64}$'){ throw 'Certificate thumbprint must be a 40- or 64-digit hexadecimal value.' }
    $script:signerArguments+=@('/sha1',$thumbprint,'/s','My')
    if($CertificateStoreLocation -eq 'LocalMachine'){ $script:signerArguments+='/sm' }
    $storePath=if($CertificateStoreLocation -eq 'LocalMachine'){'Cert:\LocalMachine\My'}else{'Cert:\CurrentUser\My'}
    $certificate=Get-ChildItem -Path $storePath | Where-Object { $_.Thumbprint -eq $thumbprint -and $_.HasPrivateKey } | Select-Object -First 1
    if(-not $certificate){ throw 'The requested code-signing certificate with accessible private-key access was not found.' }
    if(-not ($certificate.EnhancedKeyUsageList | Where-Object { [string]$_.ObjectId -eq '1.3.6.1.5.5.7.3.3' })){ throw 'The selected certificate does not include the Code Signing EKU.' }
  }
}
if(-not ($manifest.files -is [array]) -or $manifest.files.Count -lt 1){ throw 'Application stage manifest has no file inventory.' }
if([string]$manifest.databaseSchemaMigrationVersion -notmatch '^\d{4,}$'){ throw 'The application stage must record its current database schema migration version.' }
if(-not $manifest.scoring -or [string]::IsNullOrWhiteSpace([string]$manifest.scoring.formulaVersion) -or [string]::IsNullOrWhiteSpace([string]$manifest.scoring.governanceVersion) -or [string]$manifest.scoring.policySha256 -notmatch '^[a-f0-9]{64}$'){ throw 'The application stage must record the scoring formula, governance, and policy hash.' }
if(-not $manifest.sourceRevision -or [string]::IsNullOrWhiteSpace([string]$manifest.sourceRevision.sourceKind)){ throw 'The application stage must identify its source revision status.' }
if([string]$manifest.dependencies.packageLockSha256 -notmatch '^[a-f0-9]{64}$' -or [string]$manifest.dependencies.runtimeLockSha256 -notmatch '^[a-f0-9]{64}$'){ throw 'The application stage must record its dependency-manifest hashes.' }
if(Test-Path -LiteralPath (Join-Path $stage 'third-party/source-materials')){ throw 'Build-only source evidence must not enter the installer payload; rebuild the application stage.' }
$seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
foreach($entry in $manifest.files){
  $relative=([string]$entry.path).Replace('/','\')
  if([string]::IsNullOrWhiteSpace($relative) -or [IO.Path]::IsPathRooted($relative) -or $relative.Split('\') -contains '..' -or -not $seen.Add($relative)){ throw 'The stage manifest contains an unsafe or duplicate path.' }
  $filePath=[IO.Path]::GetFullPath((Join-Path $stage $relative))
  $stagePrefix=$stage.TrimEnd('\')+'\'
  if(-not $filePath.StartsWith($stagePrefix,[StringComparison]::OrdinalIgnoreCase)){ throw 'A stage manifest path escapes the application stage.' }
  if(-not (Test-Path -LiteralPath $filePath -PathType Leaf)){ throw ('A staged file is missing: '+$relative) }
  $item=Get-Item -LiteralPath $filePath -Force
  if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){ throw ('A staged file may not be a link: '+$relative) }
  $actual=Get-Sha256 $filePath
  if($actual -ne ([string]$entry.sha256).ToLowerInvariant()){ throw ('A staged file hash does not match its manifest: '+$relative) }
  if($null -ne $entry.bytes -and [long]$entry.bytes -ne [long]$item.Length){ throw ('A staged file size does not match its manifest: '+$relative) }
}
$actualStageFiles=Get-ChildItem -LiteralPath $stage -Recurse -File -Force
foreach($item in $actualStageFiles){
  if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){ throw 'Application stages may not contain linked files.' }
  $relative=$item.FullName.Substring($stage.TrimEnd('\').Length+1).Replace('\','/')
  if($relative -ne 'application-stage-manifest.json' -and -not $seen.Contains($relative.Replace('/','\'))){ throw ('An unmanifested file would enter the installer: '+$relative) }
}
if($actualStageFiles.Count -ne ($manifest.files.Count+1) -or -not ($actualStageFiles | Where-Object { $_.FullName -eq $manifestPath })){ throw 'The application stage file inventory differs from its manifest.' }
if($Release){
  $signableExtensions=@('.exe','.dll','.pyd','.sys','.ocx','.ps1','.psm1','.psd1')
  foreach($item in $actualStageFiles | Where-Object { $signableExtensions -contains $_.Extension.ToLowerInvariant() }){
    $signature=Get-AuthenticodeSignature -LiteralPath $item.FullName
    if($signature.Status -ne 'Valid' -or -not $signature.TimeStamperCertificate){ throw ('Release stage contains an unsigned, untrusted, or untimestamped code file: '+$item.FullName) }
    $verify=& $script:signtool verify /pa /v $item.FullName 2>&1
    if($LASTEXITCODE -ne 0){ throw ('SignTool verification failed for a staged file: '+($verify -join ' ')) }
  }
}
$installScript=Join-Path $projectRoot 'packaging\windows\install-dwbot.ps1'
$uninstallScript=Join-Path $projectRoot 'packaging\windows\uninstall-dwbot.ps1'
foreach($required in @($installScript,$uninstallScript)){ if(-not (Test-Path -LiteralPath $required -PathType Leaf)){ throw 'An installer support script is missing.' } }
if($PrepareExternalSigning){
  if($manifest.signed -ne $false -or $manifest.productionBuildGuards.syntheticTestModeEnabled -ne $false){
    throw 'External signing preparation requires the original unsigned, production-guarded application stage.'
  }
  $stagePrefix=$stage.TrimEnd('\')+'\'
  if($out.Equals($stage,[StringComparison]::OrdinalIgnoreCase) -or $out.StartsWith($stagePrefix,[StringComparison]::OrdinalIgnoreCase) -or
      $out -eq [IO.Path]::GetPathRoot($out) -or (Test-Path -LiteralPath $out)){
    throw 'External signing output must be a new directory outside the application stage.'
  }
  $outputParent=Split-Path -Parent $out
  for($parent=(Get-Item -LiteralPath $outputParent -Force);$null -ne $parent;$parent=$parent.Parent){
    if($parent -isnot [IO.DirectoryInfo] -or -not $parent.Exists -or ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){ throw 'External signing output requires an existing non-linked parent directory.' }
  }
  New-Item -ItemType Directory -Path $out -ErrorAction Stop | Out-Null
  $prepared=$false
  try {
    $reviewPath=Join-Path $out 'foundation-review.json'
    & (Join-Path $PSScriptRoot 'inventory-binaries.ps1') -Root $stage -OutputPath $reviewPath -FoundationReview | Out-Null
    $review=(Get-Content -LiteralPath $reviewPath -Raw | ConvertFrom-Json).foundationReview
    if($review.upstreamNativeIntegrityVerified -ne $true -or $review.generatedLauncherNotApproved.Count -ne 0 -or $review.firstPartySigningTargets.Count -ne 6){
      throw 'Application stage did not satisfy the Foundation signing-input policy.'
    }
    Remove-Item -LiteralPath $reviewPath -Force
    $signingFiles=New-Object 'System.Collections.Generic.List[object]'
    foreach($relative in $review.firstPartySigningTargets){
      $entry=@($manifest.files | Where-Object { $_.path -ceq $relative })
      if($entry.Count -ne 1){ throw 'A first-party signing target does not have an exact manifest entry.' }
      $sourcePath=Join-Path $stage $relative
      $artifactRelative='application-stage-ci/'+$relative
      $destinationPath=Join-Path $out $artifactRelative
      New-Item -ItemType Directory -Path (Split-Path -Parent $destinationPath) -Force | Out-Null
      Copy-Item -LiteralPath $sourcePath -Destination $destinationPath -ErrorAction Stop
      $hash=Get-Sha256 $destinationPath
      $size=(Get-Item -LiteralPath $destinationPath).Length
      if($hash -cne $entry[0].sha256 -or [long]$size -ne [long]$entry[0].bytes){ throw 'A signing input changed during preparation.' }
      if((Get-AuthenticodeSignature -LiteralPath $destinationPath).Status -ne 'NotSigned'){ throw 'A first-party signing input is not unsigned.' }
      $signingFiles.Add([ordered]@{path=$artifactRelative; kind='application-script'; bytes=[long]$size; sha256=$hash})
    }
    $supportDirectory=Join-Path $out 'installer-support'
    New-Item -ItemType Directory -Path $supportDirectory | Out-Null
    $supportScripts=New-ProductionInstallerScripts $installScript $uninstallScript $supportDirectory
    foreach($scriptPath in $supportScripts){
      if((Get-AuthenticodeSignature -LiteralPath $scriptPath).Status -ne 'NotSigned'){ throw 'A generated installer support script is not unsigned.' }
      $signingFiles.Add([ordered]@{
        path='installer-support/'+(Split-Path -Leaf $scriptPath)
        kind='installer-support-script'
        bytes=[long](Get-Item -LiteralPath $scriptPath).Length
        sha256=(Get-Sha256 $scriptPath)
      })
    }
    if($signingFiles.Count -ne 8){ throw 'The signing input must contain exactly eight first-party scripts.' }
    $signingManifest=[ordered]@{
      schemaVersion=1
      packageKind='unsigned-external-signing-input'
      productionSigningAuthorized=$false
      sourceRevision=$manifest.sourceRevision
      sourceStageManifestSha256=(Get-Sha256 $manifestPath)
      upstreamNativeInventorySha256=$review.upstreamNativeInventorySha256
      files=$signingFiles.ToArray()
    }
    $signingManifestPath=Join-Path $out 'signing-input-manifest.json'
    [IO.File]::WriteAllText($signingManifestPath,($signingManifest | ConvertTo-Json -Depth 10)+[Environment]::NewLine,[Text.UTF8Encoding]::new($false))
    $prepared=$true
    [pscustomobject]@{PackageKind=$signingManifest.packageKind;SigningTargets=$signingFiles.Count;ManifestSha256=(Get-Sha256 $signingManifestPath);ProductionSigningAuthorized=$false} | ConvertTo-Json -Compress
  } finally {
    if(-not $prepared -and (Test-Path -LiteralPath $out -PathType Container)){ Remove-Item -LiteralPath $out -Recurse -Force }
  }
  return
}
if($ReconcileExternalSigning){
  if($manifest.signed -ne $false -or $manifest.productionBuildGuards.syntheticTestModeEnabled -ne $false){ throw 'Reconciliation requires the original unsigned production-guarded stage.' }
  $inputHash=$ExpectedSigningInputManifestSha256.ToLowerInvariant()
  $certificateHash=$ExpectedSignerCertificateSha256.ToLowerInvariant()
  if($inputHash -cnotmatch '^[a-f0-9]{64}$' -or $certificateHash -cnotmatch '^[a-f0-9]{64}$'){ throw 'Supply independent SHA-256 pins for the original signing-input manifest and signer certificate.' }
  if([string]::IsNullOrWhiteSpace($UnsignedSigningInput) -or [string]::IsNullOrWhiteSpace($SignedSigningInput)){ throw 'Supply both original and returned signing-input directories.' }
  $original=[IO.Path]::GetFullPath($UnsignedSigningInput)
  $returned=[IO.Path]::GetFullPath($SignedSigningInput)
  $roots=@($stage,$original,$returned,$out)
  for($i=0;$i -lt $roots.Count;$i++){
    for($j=$i+1;$j -lt $roots.Count;$j++){
      $a=$roots[$i].TrimEnd('\')
      $b=$roots[$j].TrimEnd('\')
      if($a.Equals($b,[StringComparison]::OrdinalIgnoreCase) -or $a.StartsWith($b+'\',[StringComparison]::OrdinalIgnoreCase) -or $b.StartsWith($a+'\',[StringComparison]::OrdinalIgnoreCase)){ throw 'Stage, signing inputs and output must be separate non-overlapping directories.' }
    }
  }
  foreach($root in @($stage,$original,$returned)){ Assert-RegularTree $root }
  if($out -eq [IO.Path]::GetPathRoot($out) -or (Test-Path -LiteralPath $out)){ throw 'Reconciliation requires a new output directory.' }
  $outputParent=Split-Path -Parent $out
  for($parent=(Get-Item -LiteralPath $outputParent -Force); $null -ne $parent; $parent=$parent.Parent){
    if($parent -isnot [IO.DirectoryInfo] -or -not $parent.Exists){ throw ('Output parent must be an existing directory: '+$parent.FullName) }
    if(($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){ throw ('Output parent may not be a linked directory: '+$parent.FullName) }
  }
  $originalManifestPath=Join-Path $original 'signing-input-manifest.json'
  $returnedManifestPath=Join-Path $returned 'signing-input-manifest.json'
  if((Get-Sha256 $originalManifestPath) -cne $inputHash -or (Get-Sha256 $returnedManifestPath) -cne $inputHash){ throw 'Signing-input manifest differs from independent CI digest.' }
  $signingManifest=Get-Content -LiteralPath $originalManifestPath -Raw | ConvertFrom-Json
  if($signingManifest.schemaVersion -ne 1 -or $signingManifest.packageKind -cne 'unsigned-external-signing-input' -or $signingManifest.productionSigningAuthorized -ne $false -or
     $signingManifest.sourceStageManifestSha256 -cne (Get-Sha256 $manifestPath) -or
     ($signingManifest.sourceRevision | ConvertTo-Json -Depth 10 -Compress) -cne ($manifest.sourceRevision | ConvertTo-Json -Depth 10 -Compress)){ throw 'Signing input does not belong to this stage and source revision.' }
  $targets=@(
    'application-stage-ci/launch-dwbot.ps1'
    'application-stage-ci/scripts/build-participant-viewer-package.ps1'
    'application-stage-ci/scripts/launch-location.ps1'
    'application-stage-ci/scripts/verify-participant-viewer-package.ps1'
    'application-stage-ci/src/runtime/windows-credential-helper.ps1'
    'application-stage-ci/src/runtime/windows-sleep-guard.ps1'
    'installer-support/install-dwbot.release.ps1'
    'installer-support/uninstall-dwbot.release.ps1'
  )
  if($signingManifest.files.Count -ne $targets.Count){ throw 'Signing manifest must identify eight scripts.' }
  $expectedPaths=@($targets)+@('signing-input-manifest.json')
  foreach($root in @($original,$returned)){
    $files=@(Get-ChildItem -LiteralPath $root -Recurse -File -Force)
    if($files.Count -ne $expectedPaths.Count){ throw 'Signing input contains missing or unexpected files.' }
    foreach($file in $files){
      $relative=$file.FullName.Substring($root.TrimEnd('\').Length+1).Replace('\','/')
      if($expectedPaths -cnotcontains $relative){ throw 'Signing input contains an unexpected path.' }
    }
  }
  if([string]::IsNullOrWhiteSpace($SignToolPath)){
    $found=Get-Command signtool.exe -ErrorAction SilentlyContinue
    if($found){ $SignToolPath=$found.Source }
  }
  if([string]::IsNullOrWhiteSpace($SignToolPath) -or -not (Test-Path -LiteralPath $SignToolPath -PathType Leaf)){ throw 'Reconciliation requires Windows SDK SignTool.' }
  $verifier=[IO.Path]::GetFullPath($SignToolPath)
  New-Item -ItemType Directory -Path $out -ErrorAction Stop | Out-Null
  $reconciled=$false
  try{
    $reviewPath=Join-Path $out 'foundation-review.json'
    & (Join-Path $PSScriptRoot 'inventory-binaries.ps1') -Root $stage -OutputPath $reviewPath -FoundationReview | Out-Null
    $review=(Get-Content -LiteralPath $reviewPath -Raw | ConvertFrom-Json).foundationReview
    if($review.upstreamNativeIntegrityVerified -ne $true -or $review.upstreamNativeInventorySha256 -cne $signingManifest.upstreamNativeInventorySha256 -or $review.generatedLauncherNotApproved.Count -ne 0){ throw 'Original upstream inventory failed reconciliation.' }
    Remove-Item -LiteralPath $reviewPath -Force
    $newStage=Join-Path $out 'application-stage-ci'
    New-Item -ItemType Directory -Path $newStage | Out-Null
    $signedRecords=New-Object 'System.Collections.Generic.List[object]'
    foreach($relative in $targets){
      $entries=@($signingManifest.files | Where-Object { $_.path -ceq $relative })
      if($entries.Count -ne 1){ throw 'A signing target is missing or duplicated.' }
      $entry=$entries[0]
      $unsignedPath=Join-Path $original $relative
      $signedPath=Join-Path $returned $relative
      if((Get-Sha256 $unsignedPath) -cne $entry.sha256 -or [long](Get-Item -LiteralPath $unsignedPath).Length -ne [long]$entry.bytes){ throw 'Original signing input no longer matches its manifest.' }
      if((Get-AuthenticodeSignature -LiteralPath $unsignedPath).Status -ne 'NotSigned'){ throw 'Original signing input is not unsigned.' }
      if($relative.StartsWith('application-stage-ci/',[StringComparison]::Ordinal)){
        $stageRelative=$relative.Substring('application-stage-ci/'.Length)
        $stageEntries=@($manifest.files | Where-Object { $_.path -ceq $stageRelative })
        if($entry.kind -cne 'application-script' -or $stageEntries.Count -ne 1 -or $stageEntries[0].sha256 -cne $entry.sha256 -or [long]$stageEntries[0].bytes -ne [long]$entry.bytes){ throw 'Application signing input differs from stage manifest.' }
      } elseif($entry.kind -cne 'installer-support-script'){ throw 'Installer support signing input has the wrong kind.' }
      $destination=Join-Path $out $relative
      New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
      Copy-Item -LiteralPath $signedPath -Destination $destination -ErrorAction Stop
      $verifiedHash=Assert-SigningScript $unsignedPath $destination $entry.sha256 $certificateHash $verifier
      $signedRecords.Add([ordered]@{path=$relative;unsignedSha256=$entry.sha256;sha256=$verifiedHash;bytes=[long](Get-Item -LiteralPath $destination).Length})
    }
    foreach($entry in $manifest.files){
      $relative=[string]$entry.path
      $artifactRelative='application-stage-ci/'+$relative
      $destination=Join-Path $newStage $relative
      if($targets -ccontains $artifactRelative){
        $record=@($signedRecords | Where-Object { $_.path -ceq $artifactRelative })[0]
        if((Get-Sha256 $destination) -cne $record.sha256){ throw 'Reconciled signing target changed.' }
        $entry.sha256=$record.sha256
        $entry.bytes=$record.bytes
      }else{
        New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $stage $relative) -Destination $destination -ErrorAction Stop
        if((Get-Sha256 $destination) -cne $entry.sha256 -or [long](Get-Item -LiteralPath $destination).Length -ne [long]$entry.bytes){ throw 'Non-signing file changed during reconciliation.' }
      }
    }
    $manifest.signed=$true
    $manifest | Add-Member -NotePropertyName signing -NotePropertyValue ([ordered]@{
      channel='external-reconciled-review';productionQualified=$false
      reconciledAt=[DateTime]::UtcNow.ToString('o')
      signerCertificateSha256=$certificateHash
      originalSigningInputManifestSha256=$inputHash
      originalStageManifestSha256=$signingManifest.sourceStageManifestSha256
      upstreamNativeInventorySha256=$review.upstreamNativeInventorySha256
      signedFiles=6;thirdPartyUnsignedFilesArePublisherSigned=$false
    }) -Force
    $newManifestPath=Join-Path $newStage 'application-stage-manifest.json'
    [IO.File]::WriteAllText($newManifestPath,($manifest | ConvertTo-Json -Depth 20)+[Environment]::NewLine,[Text.UTF8Encoding]::new($false))
    & (Join-Path $PSScriptRoot 'inventory-binaries.ps1') -Root $newStage -OutputPath $reviewPath -FoundationReview | Out-Null
    $newReview=(Get-Content -LiteralPath $reviewPath -Raw | ConvertFrom-Json).foundationReview
    if($newReview.upstreamNativeIntegrityVerified -ne $true -or $newReview.upstreamNativeInventorySha256 -cne $review.upstreamNativeInventorySha256){ throw 'Reconciled upstream inventory verification failed.' }
    Remove-Item -LiteralPath $reviewPath -Force
    foreach($record in $signedRecords){
      $verifiedPath=Join-Path $out $record.path
      if((Get-Sha256 $verifiedPath) -cne $record.sha256 -or [long](Get-Item -LiteralPath $verifiedPath).Length -ne [long]$record.bytes){ throw 'Verified signed bytes changed before final reconciliation.' }
    }
    $result=[ordered]@{
      schemaVersion=1;packageKind='reconciled-external-signing-review';productionQualified=$false
      originalSigningInputManifestSha256=$inputHash
      originalStageManifestSha256=$signingManifest.sourceStageManifestSha256
      reconciledStageManifestSha256=(Get-Sha256 $newManifestPath)
      signerCertificateSha256=$certificateHash
      upstreamNativeInventorySha256=$newReview.upstreamNativeInventorySha256
      files=$signedRecords.ToArray()
    }
    [IO.File]::WriteAllText((Join-Path $out 'reconciliation-manifest.json'),($result | ConvertTo-Json -Depth 12)+[Environment]::NewLine,[Text.UTF8Encoding]::new($false))
    $reconciled=$true
    $result | ConvertTo-Json -Depth 12 -Compress
  }finally{
    if(-not $reconciled -and (Test-Path -LiteralPath $out -PathType Container)){ Remove-Item -LiteralPath $out -Recurse -Force }
  }
  return
}
if($FinalizeExternalInstaller){
  $manifestPin=$ExpectedInstallerManifestSha256.ToLowerInvariant()
  $certificatePin=$ExpectedSignerCertificateSha256.ToLowerInvariant()
  if($manifestPin -cnotmatch '^[a-f0-9]{64}$' -or $certificatePin -cnotmatch '^[a-f0-9]{64}$' -or
      [string]::IsNullOrWhiteSpace($UnsignedInstallerPath) -or [string]::IsNullOrWhiteSpace($SignedInstallerPath)){ throw 'Supply original and returned installers and independently obtained manifest and signer certificate SHA-256 pins.' }
  if($manifest.signed -ne $false -or $manifest.productionBuildGuards.syntheticTestModeEnabled -ne $false){ throw 'Finalization requires the original unsigned production-guarded stage.' }
  Assert-RegularTree $stage
  $unsignedFile=Assert-RegularSigningFile ([IO.Path]::GetFullPath($UnsignedInstallerPath))
  $signedFile=Assert-RegularSigningFile ([IO.Path]::GetFullPath($SignedInstallerPath))
  $original=$unsignedFile.FullName
  $returned=$signedFile.FullName
  if($original.Equals($returned,[StringComparison]::OrdinalIgnoreCase) -or $unsignedFile.Extension -ne '.exe' -or $signedFile.Extension -ne '.exe'){ throw 'Original and returned installers must be distinct EXE files.' }
  $originalManifest=(Assert-RegularSigningFile ($original+'.manifest.json')).FullName
  if((Get-Sha256 $originalManifest) -cne $manifestPin){ throw 'Installer manifest differs from the independent assembly digest.' }
  $build=Get-Content -LiteralPath $originalManifest -Raw | ConvertFrom-Json
  if($build.schemaVersion -ne 1 -or $build.packageKind -cne 'unsigned-external-installer-signing-input' -or $build.externalSigningMode -cne 'reconciled-first-party' -or
      $build.signed -ne $false -or $build.productionQualified -ne $false -or $build.productionRelease -ne $false -or
      $build.installer -cne $unsignedFile.Name -or [long]$build.installerBytes -ne $unsignedFile.Length -or $build.installerSha256 -cnotmatch '^[a-f0-9]{64}$' -or
      $build.originalStageManifestSha256 -cne (Get-Sha256 $manifestPath) -or $build.signerCertificateSha256 -cne $certificatePin -or
      ($build.sourceRevision | ConvertTo-Json -Depth 10 -Compress) -cne ($manifest.sourceRevision | ConvertTo-Json -Depth 10 -Compress)){ throw 'Installer manifest is not the expected reconciled assembly for this source stage.' }
  $evidence=(Assert-RegularSigningFile ($original+'.reconciliation.json')).FullName
  if($build.reconciliationManifest -cne (Split-Path -Leaf $evidence) -or (Get-Sha256 $evidence) -cne $build.reconciliationManifestSha256){ throw 'Reconciliation evidence differs from the assembly manifest.' }
  $reconciliation=Get-Content -LiteralPath $evidence -Raw | ConvertFrom-Json
  if($reconciliation.schemaVersion -ne 1 -or $reconciliation.packageKind -cne 'reconciled-external-signing-review' -or $reconciliation.productionQualified -ne $false -or
      $reconciliation.signerCertificateSha256 -cne $certificatePin -or $reconciliation.originalStageManifestSha256 -cne $build.originalStageManifestSha256 -or
      $reconciliation.originalSigningInputManifestSha256 -cne $build.originalSigningInputManifestSha256 -or $reconciliation.reconciledStageManifestSha256 -cne $build.sourceStageManifestSha256 -or
      $reconciliation.files.Count -ne 8){ throw 'Installer reconciliation evidence is inconsistent.' }
  foreach($name in @('install','uninstall')){
    $record=@($reconciliation.files | Where-Object { $_.path -ceq ('installer-support/'+$name+'-dwbot.release.ps1') })
    $property=$name+'ScriptSha256'
    if($record.Count -ne 1 -or $record[0].sha256 -cne $build.$property){ throw 'Embedded support script digest does not match reconciliation.' }
  }
  if([string]::IsNullOrWhiteSpace($SignToolPath)){
    $found=Get-Command signtool.exe -ErrorAction SilentlyContinue
    if($found){ $SignToolPath=$found.Source }
  }
  if([string]::IsNullOrWhiteSpace($SignToolPath) -or -not (Test-Path -LiteralPath $SignToolPath -PathType Leaf)){ throw 'Finalization requires Windows SDK SignTool.' }
  $verifier=[IO.Path]::GetFullPath($SignToolPath)
  if((Get-AuthenticodeSignature -LiteralPath $original).Status -ne 'NotSigned'){ throw 'Original installer must be unsigned.' }
  if($out -eq [IO.Path]::GetPathRoot($out) -or (Test-Path -LiteralPath $out)){ throw 'Finalization requires a new output directory.' }
  if($out.StartsWith($stage.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){ throw 'Finalization may not write inside the application stage.' }
  for($parent=(Get-Item -LiteralPath (Split-Path -Parent $out) -Force);$null -ne $parent;$parent=$parent.Parent){
    if($parent -isnot [IO.DirectoryInfo] -or -not $parent.Exists -or ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){ throw 'Finalization output requires an existing non-linked parent directory.' }
  }
  $version=([string](Get-Content -LiteralPath (Join-Path $stage 'package.json') -Raw | ConvertFrom-Json).version)
  if($version -cnotmatch '^[0-9]+[.][0-9]+[.][0-9]+(?:[-.][A-Za-z0-9.-]+)?$'){ throw 'Invalid staged version.' }
  New-Item -ItemType Directory -Path $out -ErrorAction Stop | Out-Null
  $finalized=$false
  try{
    $destination=Join-Path $out ('DWBOT-Setup-'+$version+'-x64.exe')
    Copy-Item -LiteralPath $returned -Destination $destination -ErrorAction Stop
    $signedHash=Assert-InstallerSigningBytes $original $destination $build.installerSha256
    $signature=Get-AuthenticodeSignature -LiteralPath $destination
    if($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate -or -not $signature.TimeStamperCertificate -or
        $signature.SignerCertificate.Subject -eq $signature.SignerCertificate.Issuer){ throw 'Expected a trusted, timestamped, non-self-issued installer signature.' }
    $algorithm=[Security.Cryptography.SHA256]::Create()
    try{ $actualPin=([BitConverter]::ToString($algorithm.ComputeHash($signature.SignerCertificate.RawData))).Replace('-','').ToLowerInvariant() }finally{ $algorithm.Dispose() }
    if($actualPin -cne $certificatePin -or -not ($signature.SignerCertificate.EnhancedKeyUsageList | Where-Object { [string]$_.ObjectId -eq '1.3.6.1.5.5.7.3.3' })){ throw 'Installer certificate differs from the expected code-signing certificate.' }
    $verification=& $verifier verify /pa /all /v /tw $destination 2>&1
    if($LASTEXITCODE -ne 0){ throw ('Final installer signature verification failed: '+($verification -join ' ')) }
    if((Get-Sha256 $destination) -cne $signedHash -or (Get-Sha256 $returned) -cne $signedHash -or (Get-Sha256 $originalManifest) -cne $manifestPin -or (Get-Sha256 $original) -cne $build.installerSha256){ throw 'Installer or pinned inputs changed during finalization.' }
    Copy-Item -LiteralPath $originalManifest -Destination ($destination+'.unsigned-manifest.json') -ErrorAction Stop
    Copy-Item -LiteralPath $evidence -Destination ($destination+'.reconciliation.json') -ErrorAction Stop
    if((Get-Sha256 ($destination+'.unsigned-manifest.json')) -cne $manifestPin -or (Get-Sha256 ($destination+'.reconciliation.json')) -cne $build.reconciliationManifestSha256){ throw 'Finalization evidence changed during copy.' }
    $result=[ordered]@{
      schemaVersion=1;packageKind='verified-external-signed-installer-candidate';verifiedAt=[DateTime]::UtcNow.ToString('o')
      installer=(Split-Path -Leaf $destination);installerBytes=(Get-Item -LiteralPath $destination).Length;installerSha256=$signedHash
      signed=$true;productionQualified=$false;productionRelease=$false;signatureVerified=$true;installerContentPreserved=$true
      signerCertificateSha256=$actualPin;signerSubject=$signature.SignerCertificate.Subject;timestampSignerSubject=$signature.TimeStamperCertificate.Subject
      unsignedInstallerSha256=$build.installerSha256;unsignedInstallerManifestSha256=$manifestPin
      originalStageManifestSha256=$build.originalStageManifestSha256;reconciledStageManifestSha256=$build.sourceStageManifestSha256
      reconciliationManifestSha256=$build.reconciliationManifestSha256;sourceRevision=$build.sourceRevision
      payloadZipSha256=$build.payloadZipSha256;installScriptSha256=$build.installScriptSha256;uninstallScriptSha256=$build.uninstallScriptSha256
      limitations=@('Production authorization, approved distribution policy and clean-machine acceptance remain mandatory.')
    }
    [IO.File]::WriteAllText(($destination+'.manifest.json'),($result | ConvertTo-Json -Depth 12)+[Environment]::NewLine,[Text.UTF8Encoding]::new($false))
    $finalized=$true
    $result | ConvertTo-Json -Depth 12 -Compress
  }finally{
    if(-not $finalized -and (Test-Path -LiteralPath $out -PathType Container)){ Remove-Item -LiteralPath $out -Recurse -Force }
  }
  return
}
$externalInstaller=$AssembleExternalInstaller -or $PreviewExternalInstaller
$productionShape=$Release -or $externalInstaller
$originalStage=$stage
$reconciliationHash=$null
if($externalInstaller){
  if($manifest.signed -ne $false -or $manifest.productionBuildGuards.syntheticTestModeEnabled -ne $false){ throw 'External installer assembly requires an original unsigned production-guarded stage.' }
  Assert-RegularTree $stage
  $inputRoots=@($stage)
  if($AssembleExternalInstaller){
    if([string]::IsNullOrWhiteSpace($UnsignedSigningInput) -or [string]::IsNullOrWhiteSpace($SignedSigningInput)){ throw 'External installer assembly requires original and returned signing inputs.' }
    $inputRoots+=@([IO.Path]::GetFullPath($UnsignedSigningInput),[IO.Path]::GetFullPath($SignedSigningInput))
    foreach($inputRoot in $inputRoots){ Assert-RegularTree $inputRoot }
  }
  foreach($inputRoot in $inputRoots){
    $rootPrefix=$inputRoot.TrimEnd('\')+'\'
    $outputPrefix=$out.TrimEnd('\')+'\'
    if($out.Equals($inputRoot,[StringComparison]::OrdinalIgnoreCase) -or $out.StartsWith($rootPrefix,[StringComparison]::OrdinalIgnoreCase) -or $inputRoot.StartsWith($outputPrefix,[StringComparison]::OrdinalIgnoreCase)){ throw 'External installer output must not overlap input directories.' }
  }
  if($out -eq [IO.Path]::GetPathRoot($out) -or (Test-Path -LiteralPath $out)){ throw 'External installer output must be a new directory.' }
  for($parent=(Get-Item -LiteralPath (Split-Path -Parent $out) -Force); $null -ne $parent; $parent=$parent.Parent){
    if($parent -isnot [IO.DirectoryInfo] -or -not $parent.Exists){ throw ('External installer output parent must be an existing directory: '+$parent.FullName) }
    if(($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){ throw ('External installer output parent may not be a linked directory: '+$parent.FullName) }
  }
}
if([string]::IsNullOrWhiteSpace($CompilerPath)){
  $CompilerPath=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
}
$compiler=[IO.Path]::GetFullPath($CompilerPath)
if(-not (Test-Path -LiteralPath $compiler -PathType Leaf)){ throw 'The local .NET Framework C# compiler is unavailable; no network tool installation was attempted.' }
New-Item -ItemType Directory -Path $out -Force | Out-Null
$work=Join-Path $out ('.installer-work-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$exe=$null
$releasePath=$null
$reconciliationSidecar=$null
$completed=$false
$packagedInstallScript=$installScript
$packagedUninstallScript=$uninstallScript
try {
  if($AssembleExternalInstaller){
    $reconciledRoot=Join-Path $work 'reconciled'
    & $PSCommandPath -StagePath $originalStage -OutputDirectory $reconciledRoot -ReconcileExternalSigning -UnsignedSigningInput $UnsignedSigningInput -SignedSigningInput $SignedSigningInput -ExpectedSigningInputManifestSha256 $ExpectedSigningInputManifestSha256 -ExpectedSignerCertificateSha256 $ExpectedSignerCertificateSha256 -SignToolPath $SignToolPath | Out-Null
    $reconciliationPath=Join-Path $reconciledRoot 'reconciliation-manifest.json'
    $reconciliationHash=Get-Sha256 $reconciliationPath
    $reconciliation=Get-Content -LiteralPath $reconciliationPath -Raw | ConvertFrom-Json
    $stage=Join-Path $reconciledRoot 'application-stage-ci'
    $manifestPath=Join-Path $stage 'application-stage-manifest.json'
    $manifest=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if($reconciliation.packageKind -cne 'reconciled-external-signing-review' -or $reconciliation.productionQualified -ne $false -or
       $reconciliation.reconciledStageManifestSha256 -cne (Get-Sha256 $manifestPath) -or $manifest.signing.channel -cne 'external-reconciled-review' -or $manifest.signing.productionQualified -ne $false){
      throw 'External reconciliation did not produce a valid review-only stage.'
    }
    $packagedInstallScript=Join-Path $reconciledRoot 'installer-support/install-dwbot.release.ps1'
    $packagedUninstallScript=Join-Path $reconciledRoot 'installer-support/uninstall-dwbot.release.ps1'
    foreach($name in @('install-dwbot.release.ps1','uninstall-dwbot.release.ps1')){
      $record=@($reconciliation.files | Where-Object { $_.path -ceq ('installer-support/'+$name) })
      $support=Join-Path $reconciledRoot ('installer-support/'+$name)
      if($record.Count -ne 1 -or (Get-Sha256 $support) -cne $record[0].sha256 -or [long](Get-Item -LiteralPath $support).Length -ne [long]$record[0].bytes){ throw 'Reconciled installer support script no longer matches its verified digest.' }
    }
  }elseif($PreviewExternalInstaller){
    $previewScripts=New-ProductionInstallerScripts $installScript $uninstallScript $work
    $packagedInstallScript=$previewScripts[0]
    $packagedUninstallScript=$previewScripts[1]
  }elseif($Release){
    $releaseScripts=New-ProductionInstallerScripts $installScript $uninstallScript $work
    $packagedInstallScript=$releaseScripts[0]
    $packagedUninstallScript=$releaseScripts[1]
    Invoke-ReleaseSign $packagedInstallScript $script:signerArguments
    Invoke-ReleaseSign $packagedUninstallScript $script:signerArguments
  }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  # ZIP compression changes only archive representation; each signed file's bytes remain identical.
  $payload=Join-Path $work 'DWBOT-Application-Payload.zip'
  [IO.Compression.ZipFile]::CreateFromDirectory($stage,$payload,[IO.Compression.CompressionLevel]::Optimal,$false)
  $payloadHash=Get-Sha256 $payload
  if($externalInstaller){ Assert-EmbeddedPayload $payload $manifest (Get-Sha256 $manifestPath) }
  $source=Join-Path $work 'DWBOTBootstrapper.cs'
  $bootstrapperSource=@'
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;

internal static class DWBOTBootstrapper {
  private static readonly object LogLock = new object();
  private const long MaxLogBytes = 5L * 1024L * 1024L;
  private static void RotateLogIfNeeded(string path, long incomingBytes) {
    if (!File.Exists(path) || new FileInfo(path).Length + incomingBytes <= MaxLogBytes) return;
    for (int index = 2; index >= 1; index--) {
      string source = index == 1 ? path : path + "." + (index - 1).ToString();
      string destination = path + "." + index.ToString();
      if (File.Exists(destination)) File.Delete(destination);
      if (!File.Exists(source)) continue;
      if (new FileInfo(source).Length <= MaxLogBytes) File.Move(source, destination);
      else File.Delete(source);
    }
  }
  private static void Log(string path, string message) {
    try {
      Directory.CreateDirectory(Path.GetDirectoryName(path));
      string line = "[" + DateTime.UtcNow.ToString("o") + "] [bootstrap] " + message + Environment.NewLine;
      if (line.Length > 16384) line = line.Substring(0, 16384);
      lock (LogLock) { RotateLogIfNeeded(path, Encoding.UTF8.GetByteCount(line)); File.AppendAllText(path, line, new UTF8Encoding(false)); }
    } catch { }
  }
  private static string Hash(Stream input) {
    using (SHA256 sha = SHA256.Create()) {
      byte[] value = sha.ComputeHash(input);
      return BitConverter.ToString(value).Replace("-", "").ToLowerInvariant();
    }
  }
  private static string HashResource(string name, out long length) {
    using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name)) {
      if (stream == null) throw new InvalidOperationException("A required setup component is missing.");
      length = stream.Length;
      return Hash(stream);
    }
  }
  private static void Extract(string resourceName, string target) {
    using (Stream input = Assembly.GetExecutingAssembly().GetManifestResourceStream(resourceName)) {
      if (input == null) throw new InvalidOperationException("A required setup component is missing.");
      using (FileStream output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None)) input.CopyTo(output);
    }
  }
  private static string Quote(string value) { return "\"" + value.Replace("\"", "\\\"") + "\""; }
  private static int Verify() {
    long payloadLength, installLength, uninstallLength;
    string payloadHash = HashResource("DWBOT.ApplicationPayload.zip", out payloadLength);
    string installHash = HashResource("DWBOT.install-dwbot.ps1", out installLength);
    string uninstallHash = HashResource("DWBOT.uninstall-dwbot.ps1", out uninstallLength);
    Console.WriteLine("{\"verified\":true,\"payloadSha256\":\"" + payloadHash + "\",\"payloadBytes\":" + payloadLength +
      ",\"installScriptSha256\":\"" + installHash + "\",\"installScriptBytes\":" + installLength +
      ",\"uninstallScriptSha256\":\"" + uninstallHash + "\",\"uninstallScriptBytes\":" + uninstallLength + "}");
    return 0;
  }
  [STAThread]
  public static int Main(string[] args) {
    if (args.Length == 1 && String.Equals(args[0], "--verify-package", StringComparison.Ordinal)) {
      try { return Verify(); } catch (Exception error) { Console.Error.WriteLine("Package verification failed: " + error.Message); return 2; }
    }
    string localData = Environment.GetEnvironmentVariable("LOCALAPPDATA");
    if (String.IsNullOrWhiteSpace(localData)) localData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    string temp = Path.Combine(localData, "DWBOT-setup-" + Guid.NewGuid().ToString("N"));
    string logPath = Path.Combine(localData, "DWBOT", "logs", "installer.log");
    string testRegistryRoot = Environment.GetEnvironmentVariable("DWBOT_INSTALL_TEST_REGISTRY_ROOT");
    try {
      Directory.CreateDirectory(temp);
      Directory.CreateDirectory(Path.GetDirectoryName(logPath));
      Log(logPath, "Setup bootstrapper started; preparing to extract the embedded package.");
      string payload = Path.Combine(temp, "DWBOT-Application-Payload.zip");
      string install = Path.Combine(temp, "install-dwbot.ps1");
      Extract("DWBOT.ApplicationPayload.zip", payload);
      Log(logPath, "Application payload extracted.");
      Extract("DWBOT.install-dwbot.ps1", install);
      Log(logPath, "PowerShell installer extracted.");
      Extract("DWBOT.uninstall-dwbot.ps1", Path.Combine(temp, "uninstall-dwbot.ps1"));
      Log(logPath, "Uninstaller support file extracted.");
      ProcessStartInfo info = new ProcessStartInfo();
      info.FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "WindowsPowerShell\\v1.0\\powershell.exe");
      info.Arguments = "-NoProfile -ExecutionPolicy Bypass -File " + Quote(install) + " -PayloadArchive " + Quote(payload) + " -LogPath " + Quote(logPath);
      if (!String.IsNullOrWhiteSpace(testRegistryRoot)) {
        if (!testRegistryRoot.StartsWith("HKCU:\\Software\\DWBOT-Install-Test-", StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("Installer test registry root is not isolated under the current user.");
        info.Arguments += " -TestRegistrySoftwareRoot " + Quote(testRegistryRoot);
        string testDesktop = Environment.GetEnvironmentVariable("DWBOT_INSTALL_TEST_DESKTOP_PATH");
        if (!String.IsNullOrWhiteSpace(testDesktop)) info.Arguments += " -TestDesktopPath " + Quote(testDesktop);
        if (String.Equals(Environment.GetEnvironmentVariable("DWBOT_INSTALL_TEST_SKIP_FIRST_LAUNCH"), "1", StringComparison.Ordinal)) info.Arguments += " -SkipFirstLaunch";
        if (String.Equals(Environment.GetEnvironmentVariable("DWBOT_INSTALL_TEST_AUTOSTART"), "1", StringComparison.Ordinal)) info.Arguments += " -TestAutoStartChoice On";
      }
      info.UseShellExecute = false;
      info.CreateNoWindow = true;
      int exitCode;
      Log(logPath, "Starting the Windows installer process.");
      using (Process child = Process.Start(info)) { Log(logPath, "Windows installer process started with PID " + child.Id + "."); child.WaitForExit(); exitCode = child.ExitCode; }
      Log(logPath, "Windows installer process exited with code " + exitCode + ".");
      if (exitCode != 0) {
        string detail = "No detailed log was available.";
        try {
          if (File.Exists(logPath)) {
            detail = File.ReadAllText(logPath);
            if (detail.Length > 1800) detail = detail.Substring(detail.Length - 1800);
          }
        } catch { }
        string message = "DWBOT setup did not complete (exit code " + exitCode + "). No active DWBOT process was stopped.\n\nLatest setup details:\n" + detail + "\n\nFull setup log:\n" + logPath + "\n\nCorrect the reported issue and run the installer again.";
        if (String.IsNullOrWhiteSpace(testRegistryRoot)) MessageBox.Show(message, "DWBOT Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
        else Console.Error.WriteLine(message);
      } else if (String.IsNullOrWhiteSpace(testRegistryRoot)) {
        string installRoot = Path.Combine(localData, "Programs", "DWBOT");
        string dataRoot = Path.Combine(localData, "DWBOT", "data");
        string firstLaunch = "The installer attempted to start DWBOT and saved separate application startup logs. A running process or browser-launch request does not prove that the questionnaire is visible.";
        try {
          string setupDetails = File.ReadAllText(logPath);
          if (setupDetails.Contains("DWBOT_FIRST_LAUNCH=ALREADY_RUNNING")) firstLaunch = "DWBOT was already running, and setup asked it to reopen the organizer questionnaire. If it is not visible, use the existing app window or the Desktop or Start menu shortcut.";
          else if (setupDetails.Contains("DWBOT_FIRST_LAUNCH=EXITED")) firstLaunch = "DWBOT was installed, but its first-launch process exited. Review the application startup logs below before trying again.";
          else if (setupDetails.Contains("DWBOT_FIRST_LAUNCH=START_FAILED")) firstLaunch = "DWBOT was installed, but its first-launch process could not be started. Open it from the Start menu or Desktop shortcut; review the setup log if that also fails.";
          else if (setupDetails.Contains("DWBOT_FIRST_LAUNCH=PROCESS_RUNNING")) firstLaunch = "DWBOT's application process remained active during the startup check. The browser should open the organizer questionnaire; if it is not visible, use the Desktop or Start menu shortcut and consult the startup logs.";
        } catch { }
        MessageBox.Show("DWBOT installation completed.\n\n" + firstLaunch + "\n\nKeep DWBOT running on this PC while participants use live Discord commands or submit evidence. AutoStart is optional and off by default. If you chose No during setup, open DWBOT after signing in to Windows. If the questionnaire is not visible, open DWBOT from the Start menu or double-click the Desktop shortcut. Any customized Windows sign-in entry was preserved.\n\nTo uninstall, open Windows Settings > Apps > Installed apps and select DWBOT. You can choose whether to keep local tournament data.\n\nProgram files: " + installRoot + "\nEvent data: " + dataRoot + "\nApplication startup logs: " + Path.Combine(dataRoot, "logs") + "\nSetup log: " + logPath, "DWBOT Setup", MessageBoxButtons.OK, MessageBoxIcon.Information);
      }
      return exitCode;
    } catch (Exception error) {
      Log(logPath, "Setup bootstrapper failure: " + error.ToString());
      string message = "DWBOT setup could not start: " + error.Message + "\n\nSetup log (if created):\n" + logPath;
      if (String.IsNullOrWhiteSpace(testRegistryRoot)) MessageBox.Show(message, "DWBOT Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
      else Console.Error.WriteLine(message);
      return 1;
    } finally {
      try { if (Directory.Exists(temp) && Path.GetFileName(temp).StartsWith("DWBOT-setup-", StringComparison.Ordinal)) Directory.Delete(temp, true); }
      catch { Console.Error.WriteLine("Temporary setup files could not be removed. Remove the DWBOT-setup-* folder from your Local AppData directory after closing setup."); }
    }
  }
}
'@
  if($productionShape){
    $bootstrapperSource=$bootstrapperSource.Replace('string testRegistryRoot = Environment.GetEnvironmentVariable("DWBOT_INSTALL_TEST_REGISTRY_ROOT");','string testRegistryRoot = null;')
    $testArgumentBlockPattern='(?ms)^      if \(!String\.IsNullOrWhiteSpace\(testRegistryRoot\)\) \{\r?\n.*?^      \}\r?\n(?=      info\.UseShellExecute = false;)'
    if([regex]::Matches($bootstrapperSource,$testArgumentBlockPattern).Count -ne 1){ throw 'Expected exactly one installer test argument block.' }
    $bootstrapperSource=[regex]::Replace($bootstrapperSource,$testArgumentBlockPattern,'')
    if($bootstrapperSource -match 'DWBOT_INSTALL_TEST|DWBOT-Install-Test-|TestRegistrySoftwareRoot|TestDesktopPath|TestAutoStartChoice|SkipFirstLaunch'){ throw 'Production bootstrapper transformation left a test-only installer control in the EXE.' }
  }
  $packageJson=Get-Content -LiteralPath (Join-Path $stage 'package.json') -Raw | ConvertFrom-Json
  $version=([string]$packageJson.version) -replace '[^A-Za-z0-9._-]',''
  if(-not $version){ throw 'The staged application version is invalid.' }
  if($productionShape){
    if([string]$packageJson.version -cnotmatch '^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$'){ throw 'Production installer metadata requires a canonical numeric release version.' }
    $parts=@($version.Split('.') | ForEach-Object { [int]$_ })
    if(@($parts | Where-Object { $_ -gt 65534 }).Count -ne 0){ throw 'Production installer version exceeds the Windows metadata field limits.' }
    $versionQuad=$version+'.0'
    $assemblyMetadata=@(
      '[assembly: AssemblyTitle("DWBOT Setup")]'
      '[assembly: AssemblyProduct("DWBOT")]'
      '[assembly: AssemblyDescription("DWBOT tournament management installer")]'
      ('[assembly: AssemblyVersion("'+$versionQuad+'")]')
      ('[assembly: AssemblyFileVersion("'+$versionQuad+'")]')
      ('[assembly: AssemblyInformationalVersion("'+$version+'")]')
    ) -join [Environment]::NewLine
    $anchor='internal static class DWBOTBootstrapper {'
    if([regex]::Matches($bootstrapperSource,[regex]::Escape($anchor)).Count -ne 1){ throw 'Production installer assembly metadata insertion point is ambiguous.' }
    $bootstrapperSource=$bootstrapperSource.Replace($anchor,($assemblyMetadata+[Environment]::NewLine+[Environment]::NewLine+$anchor))
  }
  Set-Content -LiteralPath $source -Value $bootstrapperSource -Encoding ASCII
  $baseName='DWBOT-Setup-'+$version+$(if($Release){'-x64'}elseif($AssembleExternalInstaller){'-external-signing-input-x64'}elseif($PreviewExternalInstaller){'-external-preview-x64'}else{'-dev-x64'})
  $suffix=if(Test-Path -LiteralPath (Join-Path $out ($baseName+'.exe'))){ '-'+(Get-Date -Format 'yyyyMMdd-HHmmss') }else{''}
  $exe=Join-Path $out ($baseName+$suffix+'.exe')
  $releasePath=$exe+'.manifest.json'
  if($AssembleExternalInstaller){
    $reconciliationSidecar=$exe+'.reconciliation.json'
    Copy-Item -LiteralPath $reconciliationPath -Destination $reconciliationSidecar -ErrorAction Stop
    if((Get-Sha256 $reconciliationSidecar) -cne $reconciliationHash){ throw 'Reconciliation sidecar differs from its verified digest.' }
  }
  $compilerTarget=if($productionShape){'winexe'}else{'exe'}
  $compilerOutput=& $compiler /nologo /optimize+ "/target:$compilerTarget" /platform:x64 /reference:System.Windows.Forms.dll "/out:$exe" "/resource:$payload,DWBOT.ApplicationPayload.zip" "/resource:$packagedInstallScript,DWBOT.install-dwbot.ps1" "/resource:$packagedUninstallScript,DWBOT.uninstall-dwbot.ps1" $source 2>&1
  if($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $exe -PathType Leaf)){ throw ('The local .NET Framework compiler failed: '+($compilerOutput -join ' ')) }
  if($externalInstaller){
    $layout=Get-PeSigningLayout ([IO.File]::ReadAllBytes($exe))
    if($layout.certificateSize -ne 0 -or (Get-AuthenticodeSignature -LiteralPath $exe).Status -ne 'NotSigned'){ throw 'External installer compiler output must be an unsigned x64 PE.' }
  }
  if($productionShape){
    $versionInfo=[Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
    if($versionInfo.ProductName -cne 'DWBOT' -or $versionInfo.ProductVersion -cne $version -or
       $versionInfo.FileMajorPart -ne $parts[0] -or $versionInfo.FileMinorPart -ne $parts[1] -or
       $versionInfo.FileBuildPart -ne $parts[2] -or $versionInfo.FilePrivatePart -ne 0){ throw 'Compiled installer product metadata does not match the staged release version.' }
  }
  if($Release){ Invoke-ReleaseSign $exe $script:signerArguments }
  $setupHash=Get-Sha256 $exe
  $packageKind=if($Release){'signed-release-candidate'}elseif($AssembleExternalInstaller){'unsigned-external-installer-signing-input'}elseif($PreviewExternalInstaller){'unsigned-external-installer-preview'}else{'unsigned-development-installer'}
  $releaseManifest=[ordered]@{
    schemaVersion=1; packageKind=$packageKind; builtAt=[DateTime]::UtcNow.ToString('o')
    installer=(Split-Path -Leaf $exe); installerBytes=(Get-Item -LiteralPath $exe).Length
    installerSha256=$setupHash; signed=[bool]$Release; productionRelease=$false
    bootstrapper='DWBOT .NET Framework self-extractor'; bootstrapperTarget='Windows x64; built-in .NET Framework 4.x'
    sourceStage=(Split-Path -Leaf $stage)
    sourceStageManifestSha256=(Get-Sha256 $manifestPath)
    sourceRevision=$manifest.sourceRevision
    databaseSchemaMigrationVersion=$manifest.databaseSchemaMigrationVersion
    scoring=$manifest.scoring
    dependencies=$manifest.dependencies
    payloadZipSha256=$payloadHash; payloadZipBytes=(Get-Item -LiteralPath $payload).Length
    installScriptSha256=(Get-Sha256 $packagedInstallScript)
    uninstallScriptSha256=(Get-Sha256 $packagedUninstallScript)
    signature=$(if($Release){[ordered]@{digestAlgorithm='SHA256';timestampProtocol='RFC3161';timestampUrl=$TimestampUrl;signerSubject=(Get-AuthenticodeSignature -LiteralPath $exe).SignerCertificate.Subject;signerThumbprint=(Get-AuthenticodeSignature -LiteralPath $exe).SignerCertificate.Thumbprint}}else{$null})
    nodeVersion=$manifest.runtimes.node; pythonVersion=$manifest.runtimes.python
    shipCatalogState=$manifest.shipCatalogState
    limitations=$(if($Release){@('Signed release candidate; Smart App Control acceptance is not guaranteed by signing alone.','A successful package build does not establish installation or first-run behavior; verify this exact package on a clean Windows 11 enforcement-mode VM.','No automatic updater is implemented; distribute signed full installers using an authenticated release channel.','Clean-machine install, upgrade, restore, and full uninstall verification remain required.','Ship mapping remains unavailable until an authorized exact-build local catalog is configured.')}else{@('Unsigned; not a production release.','A successful package build does not establish installation or first-run behavior; consult dated installation evidence for this exact package.','Clean-machine install, upgrade, restore, and full uninstall verification remain required.','Ship mapping remains unavailable until an authorized exact-build local catalog is configured.')})
  }
  if($productionShape){
    $releaseManifest['productMetadata']=[ordered]@{productName=$versionInfo.ProductName;productVersion=$versionInfo.ProductVersion;fileVersion=$versionInfo.FileVersion}
  }
  if($externalInstaller){
    $releaseManifest['productionQualified']=$false
    $releaseManifest['externalSigningMode']=if($AssembleExternalInstaller){'reconciled-first-party'}else{'unsigned-preview'}
    $releaseManifest['reconciliationManifestSha256']=$reconciliationHash
    $releaseManifest['reconciliationManifest']=if($AssembleExternalInstaller){Split-Path -Leaf $reconciliationSidecar}else{$null}
    $releaseManifest['originalStageManifestSha256']=Get-Sha256 (Join-Path $originalStage 'application-stage-manifest.json')
    $releaseManifest['signerCertificateSha256']=if($AssembleExternalInstaller){$ExpectedSignerCertificateSha256.ToLowerInvariant()}else{$null}
    $releaseManifest['originalSigningInputManifestSha256']=if($AssembleExternalInstaller){$ExpectedSigningInputManifestSha256.ToLowerInvariant()}else{$null}
    $releaseManifest['limitations']+=@('External signing artifact; not a qualified production release.','The final installer signature and clean-machine acceptance remain mandatory.')
  }
  Set-Content -LiteralPath $releasePath -Value ($releaseManifest|ConvertTo-Json -Depth 8) -Encoding UTF8
  $completed=$true
  [pscustomobject]@{PackageKind=$packageKind;Signed=[bool]$Release;Installer=(Split-Path -Leaf $exe);Sha256=$setupHash;Bytes=(Get-Item -LiteralPath $exe).Length;PayloadSha256=$payloadHash;Manifest=(Split-Path -Leaf $releasePath);ManifestSha256=(Get-Sha256 $releasePath);ProductMetadata=$releaseManifest['productMetadata']} | ConvertTo-Json -Compress
} finally {
  if(-not $completed){ foreach($partial in @($exe,$releasePath,$reconciliationSidecar)){ if($partial -and (Test-Path -LiteralPath $partial -PathType Leaf)){ Remove-Item -LiteralPath $partial -Force } } }
  $rootFull=[IO.Path]::GetFullPath($out).TrimEnd('\')+'\'
  $workFull=[IO.Path]::GetFullPath($work)
  if($workFull.StartsWith($rootFull,[StringComparison]::OrdinalIgnoreCase) -and [IO.Path]::GetFileName($workFull).StartsWith('.installer-work-')){
    if(Test-Path -LiteralPath $workFull){ Remove-Item -LiteralPath $workFull -Recurse -Force }
  }
}

