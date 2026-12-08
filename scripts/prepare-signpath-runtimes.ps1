[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$distRoot = Join-Path $projectRoot 'packaging\windows\dist'
if (-not (Test-Path -LiteralPath $distRoot -PathType Container)) { New-Item -ItemType Directory -Path $distRoot -Force | Out-Null }
$lock = Get-Content -LiteralPath (Join-Path $projectRoot 'packaging\windows\runtime-lock.json') -Raw | ConvertFrom-Json
$nodeOutput = Join-Path $distRoot 'node-runtime'
$pythonOutput = Join-Path $distRoot 'replay-runtime'
if ((Test-Path -LiteralPath $nodeOutput) -or (Test-Path -LiteralPath $pythonOutput)) { throw 'Refusing to overwrite an existing Node or Python runtime input.' }
$work = Join-Path $distRoot ('.signpath-runtime-build-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$createdNode = $false
$createdPython = $false
try {
  $archive = Join-Path $work 'node-runtime.zip'
  Invoke-WebRequest -Uri ([string]$lock.runtime.packageUrl) -OutFile $archive
  $archiveHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($archiveHash -ne [string]$lock.runtime.archiveSha256FromOfficialSignedShasums) { throw 'Node.js archive hash does not match runtime-lock.json.' }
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
  $manifest = [ordered]@{
    runtime = [ordered]@{
      version = [string]$lock.runtime.version
      platform = [string]$lock.runtime.platform
      architecture = [string]$lock.runtime.architecture
      sha256 = [string]$lock.runtime.archiveSha256FromOfficialSignedShasums
      nodeExeSha256 = $nodeHash
      officialShasumsSignatureIndependentlyVerified = [bool]$lock.runtime.officialShasumsSignatureIndependentlyVerified
    }
    sqlite = [ordered]@{ engineVersion = [string]$lock.sqlite.engineVersion }
  }
  [IO.File]::WriteAllText((Join-Path $nodeOutput 'dwbot-node-runtime-manifest.json'), ($manifest | ConvertTo-Json -Depth 6) + "`r`n", [Text.UTF8Encoding]::new($false))

  & (Join-Path $PSScriptRoot 'build-replay-runtime.ps1') -OutputDirectory $pythonOutput
  $createdPython = $true
  Write-Output 'Pinned Node.js and Python runtime artifacts prepared and hash checked.'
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
