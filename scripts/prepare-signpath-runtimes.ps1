[CmdletBinding()]
param([switch]$NodeOnly, [string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ($OutputDirectory -and (-not $NodeOnly -or -not [IO.Path]::IsPathRooted($OutputDirectory))) { throw 'Explicit runtime output requires NodeOnly and an absolute directory.' }
$distRoot = if ($OutputDirectory) { [IO.Path]::GetFullPath($OutputDirectory) } else { Join-Path $projectRoot 'packaging\windows\dist' }
if (-not (Test-Path -LiteralPath $distRoot -PathType Container)) { New-Item -ItemType Directory -Path $distRoot -Force | Out-Null }
$lock = Get-Content -LiteralPath (Join-Path $projectRoot 'packaging\windows\runtime-lock.json') -Raw | ConvertFrom-Json
$nodeOutput = Join-Path $distRoot 'node-runtime'
$pythonOutput = Join-Path $distRoot 'replay-runtime'
if ((Test-Path -LiteralPath $nodeOutput) -or (-not $NodeOnly -and (Test-Path -LiteralPath $pythonOutput))) { throw 'Refusing to overwrite an existing Node or Python runtime input.' }
$work = Join-Path $distRoot ('.signpath-runtime-build-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$createdNode = $false
$createdPython = $false
try {
  $pin=$lock.runtime.releaseSigningKeyring
  if ($pin.repository -cne 'nodejs/release-keys' -or $pin.path -cne 'gpg/pubring.kbx' -or
      $pin.commit -cnotmatch '^[a-f0-9]{40}$' -or $pin.gitBlobSha1 -cnotmatch '^[a-f0-9]{40}$' -or
      [long]$pin.bytes -lt 1 -or [long]$pin.bytes -gt 4MB) { throw 'Invalid official Node release-keyring pin.' }
  $version=[string]$lock.runtime.version
  if ($version -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+$') { throw 'Invalid pinned Node release version.' }
  $releaseBase='https://nodejs.org/dist/v'+$version
  $archiveName='node-v'+$version+'-win-x64.zip'
  if ($lock.runtime.packageUrl -cne ($releaseBase+'/'+$archiveName)) { throw 'Node runtime URL does not match the official pinned release.' }
  $git=Get-Command git.exe -ErrorAction Stop
  $gpgCommand=Get-Command gpg.exe -ErrorAction SilentlyContinue
  $gpg=if ($gpgCommand) { $gpgCommand.Source } else { Join-Path (Split-Path -Parent (Split-Path -Parent $git.Source)) 'usr/bin/gpg.exe' }
  if (-not (Test-Path -LiteralPath $gpg -PathType Leaf)) { throw 'GnuPG is required to verify the official Node release signature.' }
  $gpgv=Join-Path (Split-Path -Parent $gpg) 'gpgv.exe'
  if (-not (Test-Path -LiteralPath $gpgv -PathType Leaf)) { throw 'GnuPG gpgv.exe is required for isolated release verification.' }
  $keyring=Join-Path $work 'nodejs-release-keyring.kbx'
  $signedChecksums=Join-Path $work 'SHASUMS256.txt.sig'
  $verifiedChecksums=Join-Path $work 'SHASUMS256.verified.txt'
  $gpgHome=Join-Path $work 'gnupg'
  New-Item -ItemType Directory -Path $gpgHome -ErrorAction Stop | Out-Null
  Invoke-WebRequest -Uri ('https://raw.githubusercontent.com/nodejs/release-keys/'+$pin.commit+'/gpg/pubring.kbx') -OutFile $keyring
  $actualBlob=((& $git.Source hash-object --no-filters -- $keyring) -join '').Trim()
  if ($LASTEXITCODE -ne 0 -or $actualBlob -cne $pin.gitBlobSha1 -or (Get-Item -LiteralPath $keyring).Length -ne [long]$pin.bytes) { throw 'Node release keyring differs from its pinned upstream Git blob.' }
  $keyringSha256=(Get-FileHash -LiteralPath $keyring -Algorithm SHA256).Hash.ToLowerInvariant()
  Invoke-WebRequest -Uri ($releaseBase+'/SHASUMS256.txt.sig') -OutFile $signedChecksums
  Invoke-WebRequest -Uri ($releaseBase+'/SHASUMS256.txt') -OutFile $verifiedChecksums
  if ((Get-Item -LiteralPath $signedChecksums).Length -gt 1MB -or (Get-Item -LiteralPath $verifiedChecksums).Length -gt 1MB) { throw 'Unexpectedly large Node checksum or signature file.' }
  # Use gpgv's isolated default keyring and relative paths, compatible with both
  # native Windows GnuPG and the MSYS build supplied by Git for Windows.
  $trustedKeyring=Join-Path $gpgHome 'trustedkeys.kbx'
  Copy-Item -LiteralPath $keyring -Destination $trustedKeyring -ErrorAction Stop
  if ((Get-FileHash -LiteralPath $trustedKeyring -Algorithm SHA256).Hash.ToLowerInvariant() -cne $keyringSha256) { throw 'Isolated Node verification keyring differs from its pinned source.' }
  Push-Location -LiteralPath $gpgHome
  try {
    $verification=@(& $gpgv --homedir . --status-fd 1 ../SHASUMS256.txt.sig ../SHASUMS256.verified.txt 2>&1)
    $verifyExit=$LASTEXITCODE
  } finally { Pop-Location }
  $statusLines=@($verification | ForEach-Object { [string]$_ } | Where-Object { $_ -match '^\[GNUPG:\]' })
  $valid=@($statusLines | Where-Object { $_ -cmatch '^\[GNUPG:\] VALIDSIG [A-F0-9]{40,64} ' })
  if ($verifyExit -ne 0 -or $valid.Count -ne 1 -or @($statusLines | Where-Object { $_ -match '^\[GNUPG:\] (BADSIG|ERRSIG|NO_PUBKEY|REVKEYSIG|EXPKEYSIG|EXPSIG|KEYREVOKED|KEYEXPIRED|SIGEXPIRED)( |$)' }).Count -ne 0 -or -not (Test-Path -LiteralPath $verifiedChecksums -PathType Leaf)) { $diagnostics=(@($verification | ForEach-Object { [string]$_ }) -join [Environment]::NewLine)
    throw ('Official Node release checksum signature verification failed (exit '+$verifyExit+'). GnuPG output: '+$diagnostics.Substring(0,[Math]::Min(4000,$diagnostics.Length))) }
  $signingFingerprint=([regex]::Match($valid[0],'^\[GNUPG:\] VALIDSIG ([A-F0-9]{40,64}) ')).Groups[1].Value
  $checksums=Get-Content -LiteralPath $verifiedChecksums
  foreach ($target in @(@{name=$archiveName;hash=[string]$lock.runtime.archiveSha256FromOfficialSignedShasums},@{name='win-x64/node.exe';hash=[string]$lock.runtime.standaloneNodeExeSha256FromOfficialSignedShasums})) {
    $pattern='^([a-f0-9]{64})  '+[regex]::Escape($target.name)+'$'
    $matched=@($checksums | Where-Object { $_ -cmatch $pattern })
    if ($matched.Count -ne 1 -or ([regex]::Match($matched[0],$pattern)).Groups[1].Value -cne $target.hash) { throw ('Verified Node release checksum differs from runtime lock: '+$target.name) }
  }
  $shasumsEvidence=[ordered]@{
    keyringCommit=$pin.commit;keyringGitBlobSha1=$pin.gitBlobSha1;keyringSha256=$keyringSha256
    signedChecksumsSha256=(Get-FileHash -LiteralPath $signedChecksums -Algorithm SHA256).Hash.ToLowerInvariant()
    verifiedChecksumsSha256=(Get-FileHash -LiteralPath $verifiedChecksums -Algorithm SHA256).Hash.ToLowerInvariant()
    signerFingerprint=$signingFingerprint
  }
  $candidate=$lock.runtime.independentCandidateVerification
  if ($signingFingerprint -cne [string]$candidate.signerFingerprint -or $shasumsEvidence.signedChecksumsSha256 -cne [string]$candidate.signedChecksumsSha256 -or $shasumsEvidence.verifiedChecksumsSha256 -cne [string]$candidate.verifiedChecksumsSha256) { throw 'Node release signature evidence differs from the authenticated candidate.' }
  Write-Output ('Official Node release checksum signature verified; signer='+$signingFingerprint+'; keyring='+$pin.commit)
  $archive = Join-Path $work 'node-runtime.zip'
  Invoke-WebRequest -Uri ([string]$lock.runtime.packageUrl) -OutFile $archive
  $archiveHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
  if ((Get-Item -LiteralPath $archive).Length -ne [long]$lock.runtime.archiveBytes -or $archiveHash -cne [string]$lock.runtime.archiveSha256FromOfficialSignedShasums) { throw 'Node.js archive hash does not match runtime-lock.json.' }
  $nodeExtract = Join-Path $work 'node-extracted'
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($archive,$nodeExtract)
  $nodeDirectories = @(Get-ChildItem -LiteralPath $nodeExtract -Directory)
  if ($nodeDirectories.Count -ne 1) { throw 'Node.js archive did not contain exactly one runtime folder.' }
  $nodeDirectory = $nodeDirectories[0]
  Move-Item -LiteralPath $nodeDirectory.FullName -Destination $nodeOutput
  $createdNode = $true
  $nodeExe = Join-Path $nodeOutput 'node.exe'
  if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) { throw 'Pinned Node.js archive is missing node.exe.' }
  $nodeHash = (Get-FileHash -LiteralPath $nodeExe -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($nodeHash -ne [string]$lock.runtime.nodeExeSha256) { throw 'Node.exe hash does not match runtime-lock.json.' }
  $licensePath=Join-Path $nodeOutput 'LICENSE'
  if ((Get-Item -LiteralPath $nodeExe).Length -ne [long]$candidate.zipNodeExeBytes -or
      (Get-FileHash -LiteralPath $licensePath -Algorithm SHA256).Hash.ToLowerInvariant() -cne [string]$candidate.windowsLicenseSha256) { throw 'Pinned Node executable size or bundled license hash mismatch.' }
  $probe=& $nodeExe -p 'JSON.stringify({version:process.versions.node,platform:process.platform,architecture:process.arch,sqlite:process.versions.sqlite})'
  if ($LASTEXITCODE -ne 0) { throw 'Verified Node runtime probe failed.' }
  $probe=$probe | ConvertFrom-Json
  if ($probe.version -cne $version -or $probe.platform -cne 'win32' -or $probe.architecture -cne 'x64' -or $probe.sqlite -cne $lock.sqlite.engineVersion) { throw 'Verified Node runtime identity mismatch.' }
  $manifest = [ordered]@{
    runtime = [ordered]@{
      version = [string]$lock.runtime.version
      platform = [string]$lock.runtime.platform
      architecture = [string]$lock.runtime.architecture
      sha256 = [string]$lock.runtime.archiveSha256FromOfficialSignedShasums
      nodeExeSha256 = $nodeHash
      officialShasumsSignatureIndependentlyVerified = $true
      shasumsVerification = $shasumsEvidence
    }
    sqlite = [ordered]@{ engineVersion = [string]$lock.sqlite.engineVersion }
  }
  [IO.File]::WriteAllText((Join-Path $nodeOutput 'dwbot-node-runtime-manifest.json'), ($manifest | ConvertTo-Json -Depth 6) + "`r`n", [Text.UTF8Encoding]::new($false))

  if (-not $NodeOnly) {
    & (Join-Path $PSScriptRoot 'build-replay-runtime.ps1') -OutputDirectory $pythonOutput
    $createdPython = $true
  }
  Write-Output 'Pinned runtime artifacts prepared and hash checked.'
} catch {
  if ($createdPython -and (Test-Path -LiteralPath $pythonOutput -PathType Container)) {
    $resolved = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $pythonOutput).Path)
    if ([IO.Path]::GetDirectoryName($resolved) -ine [IO.Path]::GetFullPath($distRoot)) { throw 'Refusing cleanup of a Python runtime outside the exact dist root.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
  if ($createdNode -and (Test-Path -LiteralPath $nodeOutput -PathType Container)) {
    $resolved = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $nodeOutput).Path)
    if ([IO.Path]::GetDirectoryName($resolved) -ine [IO.Path]::GetFullPath($distRoot)) { throw 'Refusing cleanup of a Node runtime outside the exact dist root.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
  throw
} finally {
  if (Test-Path -LiteralPath $work -PathType Container) {
    $resolved = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $work).Path)
    if ([IO.Path]::GetDirectoryName($resolved) -ine [IO.Path]::GetFullPath($distRoot) -or -not [IO.Path]::GetFileName($resolved).StartsWith('.signpath-runtime-build-')) { throw 'Refusing temporary runtime cleanup outside its exact generated directory.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
  }
}
