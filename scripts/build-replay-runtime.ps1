[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)]
  [string]$OutputDirectory,
  [string]$RuntimeArchivePath
)

$ErrorActionPreference = 'Stop'
$runtimeVersion = '3.15.2'
$runtimeUrl = 'https://www.python.org/ftp/python/3.15.2/python-3.15.2-embed-amd64.zip'
$runtimeSha256 = 'd012f3aa29cf07436dae8aea1fec0fd195c2612a0b059b1f915ae0afb9ad1f62'
$expectedPackages = [ordered]@{
  'wows-replay-parser' = '0.1.4'
  'construct' = '2.10.70'
  'lxml' = '6.1.3'
  'pycryptodome' = '4.4.0'
}
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$requirementsFile = Join-Path $PSScriptRoot '..\packaging\windows\replay-parser-requirements.txt'
if (-not (Test-Path -LiteralPath $requirementsFile -PathType Leaf)) {
  throw 'Pinned replay parser requirements file is missing.'
}
$requirementsFile = [IO.Path]::GetFullPath($requirementsFile)
$runtimeLockPath = Join-Path $projectRoot 'packaging\windows\runtime-lock.json'
$runtimeLock = [IO.File]::ReadAllText($runtimeLockPath) | ConvertFrom-Json
$requirementsHash = (Get-FileHash -LiteralPath $requirementsFile -Algorithm SHA256).Hash.ToLowerInvariant()
if ($requirementsHash -cne [string]$runtimeLock.replayParser.requirementsSha256) {
  throw 'Replay parser requirements do not match runtime-lock.json.'
}
$expectedWheelHashes = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
foreach ($entry in @($runtimeLock.replayParser.wheels)) {
  if ([string]$entry.file -cnotmatch '^[A-Za-z0-9_.-]+\.whl$' -or [string]$entry.sha256 -cnotmatch '^[a-f0-9]{64}$' -or $expectedWheelHashes.ContainsKey([string]$entry.file)) {
    throw 'Runtime lock contains an invalid or duplicate wheel record.'
  }
  $expectedWheelHashes.Add([string]$entry.file, [string]$entry.sha256)
}
if ($expectedWheelHashes.Count -ne $expectedPackages.Count) { throw 'Runtime lock must identify every pinned replay parser wheel.' }
$outputPath = [IO.Path]::GetFullPath($OutputDirectory)
$outputParent = Split-Path -Parent $outputPath
if (-not $outputParent -or $outputPath -eq [IO.Path]::GetPathRoot($outputPath)) {
  throw 'Choose a specific runtime output folder.'
}
if (Test-Path -LiteralPath $outputPath) {
  throw 'Refusing to overwrite an existing runtime output path.'
}
if (-not (Test-Path -LiteralPath $outputParent -PathType Container)) {
  New-Item -ItemType Directory -Path $outputParent | Out-Null
}
$outputParent = [IO.Path]::GetFullPath($outputParent)

$launcher = Get-Command py -ErrorAction SilentlyContinue
if (-not $launcher) { throw 'Python 3.15.2 is required on the build machine; install it from the official Python release before building.' }
$bootstrap = $launcher.Source
$hostVersion = (& $bootstrap -3.15 -c "import sys; print('.'.join(map(str,sys.version_info[:3])))" 2>$null | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $hostVersion -ne $runtimeVersion) {
  throw "Build host must provide Python $runtimeVersion x64 to build the pinned replay runtime."
}
$hostBits = (& $bootstrap -3.15 -c "import struct; print(struct.calcsize('P')*8)" 2>$null | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $hostBits -ne '64') { throw 'Build host Python must be 64-bit.' }

$workPath = Join-Path $outputParent ('.dwbot-replay-runtime-build-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $workPath | Out-Null
try {
  $zipPath = Join-Path $workPath 'python-3.15.2-embed-amd64.zip'
  if ($RuntimeArchivePath) {
    if (-not [IO.Path]::IsPathRooted($RuntimeArchivePath) -or -not (Test-Path -LiteralPath $RuntimeArchivePath -PathType Leaf)) {
      throw 'A locally supplied runtime archive must be an existing absolute file path.'
    }
    Copy-Item -LiteralPath ([IO.Path]::GetFullPath($RuntimeArchivePath)) -Destination $zipPath
  } else {
    Invoke-WebRequest -Uri $runtimeUrl -OutFile $zipPath -UseBasicParsing
  }
  $actualSha256 = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualSha256 -ne $runtimeSha256) { throw 'Downloaded official Python runtime hash did not match the pinned release.' }

  $stageRuntime = Join-Path $workPath 'python'
  New-Item -ItemType Directory -Path $stageRuntime | Out-Null
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($zipPath,$stageRuntime)
  $pthFile = Join-Path $stageRuntime 'python315._pth'
  if (-not (Test-Path -LiteralPath $pthFile -PathType Leaf)) { throw 'Expected Python 3.15 isolated path file is missing.' }
  $pthText = [IO.File]::ReadAllText($pthFile)
  if ($pthText -notmatch '(?m)^Lib\\site-packages\s*$') {
    $newline = if ($pthText.Contains("`r`n")) { "`r`n" } else { "`n" }
    $siteLine = 'Lib\site-packages'
    if ($pthText -match '(?m)^#import site\s*$') {
      $pthText = [regex]::Replace($pthText, '(?m)^#import site\s*$', [System.Text.RegularExpressions.MatchEvaluator]{ param($m) $siteLine + $newline + $m.Value }, 1)
    } else {
      $pthText = $pthText.TrimEnd("`r", "`n") + $newline + $siteLine + $newline
    }
    [IO.File]::WriteAllText($pthFile, $pthText, [System.Text.UTF8Encoding]::new($false))
  }

  $wheelDirectory = Join-Path $workPath 'wheels'
  New-Item -ItemType Directory -Path $wheelDirectory | Out-Null
  & $bootstrap -3.15 -m pip download --disable-pip-version-check --no-input --only-binary=:all: --index-url https://pypi.org/simple --dest $wheelDirectory -r $requirementsFile
  if ($LASTEXITCODE -ne 0) { throw 'Pinned replay parser wheels could not be downloaded from PyPI.' }
  $wheels = @(Get-ChildItem -LiteralPath $wheelDirectory -Filter '*.whl' -File)
  if ($wheels.Count -ne $expectedWheelHashes.Count) { throw 'The downloaded wheel set does not match runtime-lock.json.' }
  foreach ($wheel in $wheels) {
    if (-not $expectedWheelHashes.ContainsKey($wheel.Name)) { throw "Unapproved replay parser wheel: $($wheel.Name)" }
    $wheelHash = (Get-FileHash -LiteralPath $wheel.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($wheelHash -cne $expectedWheelHashes[$wheel.Name]) { throw "Replay parser wheel hash mismatch: $($wheel.Name)" }
  }

  $sitePackages = Join-Path $stageRuntime 'Lib\site-packages'
  New-Item -ItemType Directory -Path $sitePackages | Out-Null
  & $bootstrap -3.15 -m pip install --disable-pip-version-check --no-input --no-index --no-deps --no-compile --target $sitePackages @($wheels.FullName)
  if ($LASTEXITCODE -ne 0) { throw 'Pinned replay parser wheels could not be staged into the isolated runtime.' }

  $pythonExe = Join-Path $stageRuntime 'python.exe'
  $probeCode = "import importlib.metadata as m,json,struct,sys; import wows_replay_parser,construct,lxml,Crypto; print(json.dumps({'pythonVersion':'.'.join(map(str,sys.version_info[:3])),'platform':sys.platform,'pointerBits':struct.calcsize('P')*8,'packages':{name:m.version(name) for name in ['wows-replay-parser','construct','lxml','pycryptodome']}}))"
  $probeText = (& $pythonExe -I -c $probeCode 2>$null | Out-String).Trim()
  if ($LASTEXITCODE -ne 0) { throw 'Staged Python runtime failed its isolated package import check.' }
  $probe = $probeText | ConvertFrom-Json
  if ($probe.pythonVersion -ne $runtimeVersion -or $probe.platform -ne 'win32' -or $probe.pointerBits -ne 64) {
    throw 'Staged Python runtime version or Windows architecture did not match the selected runtime.'
  }
  foreach ($packageName in $expectedPackages.Keys) {
    if ($probe.packages.$packageName -ne $expectedPackages[$packageName]) { throw "Staged package version mismatch: $packageName." }
  }

  $wheelRecords = @($wheels | Sort-Object Name | ForEach-Object {
    [ordered]@{ file = $_.Name; sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
  })
  $manifest = [ordered]@{
    schemaVersion = 1
    runtime = [ordered]@{ name = 'CPython'; version = $runtimeVersion; platform = 'win32'; architecture = 'x64'; distribution = 'official Windows embeddable package'; url = $runtimeUrl; sha256 = $runtimeSha256 }
    parser = [ordered]@{ name = 'wows-replay-parser'; version = $expectedPackages['wows-replay-parser']; license = 'Apache-2.0'; source = 'https://github.com/toalba/wows-replay-parser' }
    packages = $expectedPackages
    wheels = $wheelRecords
    buildHost = [ordered]@{ pythonVersion = $hostVersion; pointerBits = [int]$hostBits }
    packageImportProbe = [ordered]@{ pythonVersion = $probe.pythonVersion; platform = $probe.platform; pointerBits = $probe.pointerBits; packages = $probe.packages }
  }
  $manifestPath = Join-Path $stageRuntime 'dwbot-runtime-manifest.json'
  $manifestText = $manifest | ConvertTo-Json -Depth 8
  [IO.File]::WriteAllText($manifestPath, $manifestText + "`r`n", [System.Text.UTF8Encoding]::new($false))

  [IO.Directory]::Move($stageRuntime, $outputPath)
  Write-Output ('Replay runtime created: ' + $outputPath)
  Write-Output ('Python ' + $probe.pythonVersion + ' x64; parser ' + $probe.packages.'wows-replay-parser' + '; four pinned packages imported successfully.')
} finally {
  if (Test-Path -LiteralPath $workPath) {
    $resolvedWork = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $workPath).Path)
    if ((Split-Path -Parent $resolvedWork) -ne $outputParent -or -not (Split-Path -Leaf $resolvedWork).StartsWith('.dwbot-replay-runtime-build-')) {
      throw 'Refusing to clean a work path outside the newly created runtime build directory.'
    }
    Remove-Item -LiteralPath $resolvedWork -Recurse -Force
  }
}