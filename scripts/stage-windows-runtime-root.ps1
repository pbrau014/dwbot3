[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)]
  [string]$OutputDirectory,
  [switch]$RequireVerifiedNodeShasums
)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$distRoot = [IO.Path]::GetFullPath((Join-Path $projectRoot 'packaging\windows\dist'))
if (-not [IO.Path]::IsPathRooted($OutputDirectory)) {
  throw 'OutputDirectory must be an absolute path under packaging\windows\dist.'
}
$outputPath = [IO.Path]::GetFullPath($OutputDirectory)
$outputParent = [IO.Path]::GetFullPath((Split-Path -Parent $outputPath))
if ($outputParent -ine $distRoot -or [IO.Path]::GetFileName($outputPath) -in @('node-runtime', 'replay-runtime')) {
  throw 'OutputDirectory must be a new direct child of packaging\windows\dist and cannot replace either source runtime.'
}
if (Test-Path -LiteralPath $outputPath) {
  throw 'OutputDirectory already exists; this staging script never overwrites an existing path.'
}

$lockPath = Join-Path $projectRoot 'packaging\windows\runtime-lock.json'
$nodeSource = Join-Path $distRoot 'node-runtime'
$pythonSource = Join-Path $distRoot 'replay-runtime'
$requirementsPath = Join-Path $projectRoot 'packaging\windows\replay-parser-requirements.txt'
$nodeManifestPath = Join-Path $nodeSource 'dwbot-node-runtime-manifest.json'
$pythonManifestPath = Join-Path $pythonSource 'dwbot-runtime-manifest.json'
foreach ($requiredPath in @($lockPath, $nodeSource, $pythonSource, $requirementsPath, $nodeManifestPath, $pythonManifestPath)) {
  if (-not (Test-Path -LiteralPath $requiredPath)) { throw "Required pinned runtime input is missing: $requiredPath" }
}

$lock = [IO.File]::ReadAllText($lockPath) | ConvertFrom-Json
$nodeManifest = [IO.File]::ReadAllText($nodeManifestPath) | ConvertFrom-Json
$pythonManifest = [IO.File]::ReadAllText($pythonManifestPath) | ConvertFrom-Json
$nodeExe = Join-Path $nodeSource 'node.exe'
$pythonExe = Join-Path $pythonSource 'python.exe'
$nodeExeHash = (Get-FileHash -LiteralPath $nodeExe -Algorithm SHA256).Hash.ToLowerInvariant()
$pythonExeHash = (Get-FileHash -LiteralPath $pythonExe -Algorithm SHA256).Hash.ToLowerInvariant()
$nodeManifestHash = (Get-FileHash -LiteralPath $nodeManifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
$pythonManifestHash = (Get-FileHash -LiteralPath $pythonManifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
$requirementsHash = (Get-FileHash -LiteralPath $requirementsPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($nodeExeHash -ne $lock.runtime.nodeExeSha256 -or $nodeExeHash -ne $nodeManifest.runtime.nodeExeSha256) {
  throw 'Node executable hash differs from the locked runtime artifacts.'
}
if ($nodeManifest.runtime.sha256 -ne $lock.runtime.archiveSha256FromOfficialSignedShasums -or
    $nodeManifest.runtime.version -ne $lock.runtime.version -or
    $nodeManifest.sqlite.engineVersion -ne $lock.sqlite.engineVersion) {
  throw 'Node runtime manifest does not match runtime-lock.json.'
}
$nodeVerified=$nodeManifest.runtime.officialShasumsSignatureIndependentlyVerified
if ($nodeVerified -isnot [bool]) { throw 'Node checksum signature verification status must be Boolean.' }
if (($RequireVerifiedNodeShasums -or $lock.runtime.officialShasumsSignatureIndependentlyVerified -eq $true) -and -not $nodeVerified) { throw 'This build requires verification of the official Node release checksum signature.' }
if ($nodeVerified) {
  $proof=$nodeManifest.runtime.shasumsVerification
  $keyring=$lock.runtime.releaseSigningKeyring
  $candidate=$lock.runtime.independentCandidateVerification
  if (-not $proof -or -not $keyring -or $keyring.commit -cnotmatch '^[a-f0-9]{40}$' -or $keyring.gitBlobSha1 -cnotmatch '^[a-f0-9]{40}$' -or
      $proof.keyringCommit -cne $keyring.commit -or $proof.keyringGitBlobSha1 -cne $keyring.gitBlobSha1 -or
      $proof.keyringSha256 -cnotmatch '^[a-f0-9]{64}$' -or $proof.signedChecksumsSha256 -cnotmatch '^[a-f0-9]{64}$' -or
      $proof.verifiedChecksumsSha256 -cnotmatch '^[a-f0-9]{64}$' -or $proof.signerFingerprint -cnotmatch '^[A-F0-9]{40,64}$' -or
      $proof.signerFingerprint -cne $candidate.signerFingerprint -or $proof.signedChecksumsSha256 -cne $candidate.signedChecksumsSha256 -or
      $proof.verifiedChecksumsSha256 -cne $candidate.verifiedChecksumsSha256 -or
      (Get-FileHash -LiteralPath (Join-Path $nodeSource 'LICENSE') -Algorithm SHA256).Hash.ToLowerInvariant() -cne $candidate.windowsLicenseSha256) { throw 'Node release checksum signature evidence is missing or inconsistent.' }
}
if ($pythonExeHash -ne $lock.replayParser.python.pythonExeSha256 -or
    $pythonManifestHash -ne $lock.replayParser.python.runtimeManifestSha256 -or
    $pythonManifest.runtime.sha256 -ne $lock.replayParser.python.sha256FromOfficialRelease -or
    $requirementsHash -ne $lock.replayParser.requirementsSha256) {
  throw 'Python executable, source archive, requirements, or runtime manifest does not match runtime-lock.json.'
}
foreach ($packageEntry in $lock.replayParser.requirements) {
  $pair = $packageEntry -split '==', 2
  if ($pair.Count -ne 2 -or $pythonManifest.packages.($pair[0]) -ne $pair[1]) {
    throw "Python runtime manifest does not match the pinned package requirement: $packageEntry"
  }
}

$nodeNoticeFiles = @('LICENSE', 'README.md', 'CHANGELOG.md')
foreach ($noticeFile in $nodeNoticeFiles) {
  if (-not (Test-Path -LiteralPath (Join-Path $nodeSource $noticeFile) -PathType Leaf)) {
    throw "Node runtime license or source notice is missing: $noticeFile"
  }
}
$pythonRequiredNotices = @(
  'LICENSE.txt',
  'Lib\site-packages\wows_replay_parser-0.1.4.dist-info\licenses\LICENSE',
  'Lib\site-packages\construct-2.10.70.dist-info\LICENSE',
  'Lib\site-packages\lxml-6.1.3.dist-info\licenses\LICENSE.txt',
  'Lib\site-packages\pycryptodome-4.4.0.dist-info\licenses\LICENSE.rst'
)
foreach ($noticeFile in $pythonRequiredNotices) {
  if (-not (Test-Path -LiteralPath (Join-Path $pythonSource $noticeFile) -PathType Leaf)) {
    throw "Python runtime or dependency license notice is missing: $noticeFile"
  }
}

$nodeProbeCode = 'JSON.stringify({node:process.version,sqlite:process.versions.sqlite,platform:process.platform,architecture:process.arch})'
$nodeProbeText = (& $nodeExe -p $nodeProbeCode 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0) { throw 'Node runtime probe failed.' }
$nodeProbe = $nodeProbeText | ConvertFrom-Json
if ($nodeProbe.node -ne ('v' + $lock.runtime.version) -or $nodeProbe.sqlite -ne $lock.sqlite.engineVersion -or
    $nodeProbe.platform -ne 'win32' -or $nodeProbe.architecture -ne 'x64') {
  throw 'Node runtime version, SQLite engine, platform, or architecture does not match the lock.'
}
$pythonProbeCode = 'import importlib.metadata as m,json,struct,sys; import wows_replay_parser,construct,lxml,Crypto; print(json.dumps({"pythonVersion":".".join(map(str,sys.version_info[:3])),"platform":sys.platform,"pointerBits":struct.calcsize("P")*8,"packages":{name:m.version(name) for name in ["wows-replay-parser","construct","lxml","pycryptodome"]}}))'
$pythonProbeEncoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($pythonProbeCode))
$pythonProbeRunner = 'import base64,sys;exec(base64.b64decode(sys.argv[1]))'
$pythonProbeText = (& $pythonExe -I -c $pythonProbeRunner $pythonProbeEncoded 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0) { throw 'Isolated Python runtime import probe failed.' }
$pythonProbe = $pythonProbeText | ConvertFrom-Json
if ($pythonProbe.pythonVersion -ne $lock.replayParser.python.version -or $pythonProbe.platform -ne 'win32' -or
    $pythonProbe.pointerBits -ne 64) {
  throw 'Python runtime version, platform, or architecture does not match the lock.'
}
foreach ($packageEntry in $lock.replayParser.requirements) {
  $pair = $packageEntry -split '==', 2
  if ($pythonProbe.packages.($pair[0]) -ne $pair[1]) { throw "Isolated Python probe has a package mismatch: $packageEntry" }
}

$temporaryRoot = Join-Path $distRoot ('.dwbot-runtime-root-stage-' + [guid]::NewGuid().ToString('N'))
$outputCreatedByThisScript = $false
try {
  New-Item -ItemType Directory -Path $temporaryRoot | Out-Null
  $nodeTarget = Join-Path $temporaryRoot 'node'
  $pythonTarget = Join-Path $temporaryRoot 'python'
  $sourceTarget = Join-Path $temporaryRoot 'src'
  New-Item -ItemType Directory -Path $nodeTarget, $pythonTarget, $sourceTarget | Out-Null
  foreach ($fileName in @('node.exe', 'LICENSE', 'README.md', 'CHANGELOG.md', 'dwbot-node-runtime-manifest.json')) {
    Copy-Item -LiteralPath (Join-Path $nodeSource $fileName) -Destination $nodeTarget
  }
  foreach ($item in Get-ChildItem -LiteralPath $pythonSource -Force) {
    Copy-Item -LiteralPath $item.FullName -Destination $pythonTarget -Recurse -Force
  }
  $replaySource = Join-Path $projectRoot 'src\replay'
  $replayTarget = Join-Path $sourceTarget 'replay'
  New-Item -ItemType Directory -Path $replayTarget | Out-Null
  foreach ($sourceFile in Get-ChildItem -LiteralPath $replaySource -Recurse -File) {
    $relativePath = [IO.Path]::GetRelativePath($replaySource, $sourceFile.FullName)
    $pathSegments = $relativePath -split '[\\/]'
    if (($pathSegments -contains '__pycache__') -or ([IO.Path]::GetExtension($relativePath) -ieq '.pyc')) { continue }
    $destinationFile = Join-Path $replayTarget $relativePath
    $destinationDirectory = Split-Path -Parent $destinationFile
    if (-not (Test-Path -LiteralPath $destinationDirectory)) {
      New-Item -ItemType Directory -Path $destinationDirectory -Force | Out-Null
    }
    Copy-Item -LiteralPath $sourceFile.FullName -Destination $destinationFile
  }
  Copy-Item -LiteralPath (Join-Path $projectRoot 'package.json') -Destination $temporaryRoot

  $copiedNodeHash = (Get-FileHash -LiteralPath (Join-Path $nodeTarget 'node.exe') -Algorithm SHA256).Hash.ToLowerInvariant()
  $copiedPythonHash = (Get-FileHash -LiteralPath (Join-Path $pythonTarget 'python.exe') -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($copiedNodeHash -ne $lock.runtime.nodeExeSha256 -or $copiedPythonHash -ne $lock.replayParser.python.pythonExeSha256) {
    throw 'Copied runtime executables failed their locked hash checks.'
  }
  $stageLicenseFiles = @('node/LICENSE') + @(
    Get-ChildItem -LiteralPath $pythonTarget -Recurse -File |
      Where-Object { $_.Name -match '(?i)license|notice|copying' } |
      ForEach-Object { [IO.Path]::GetRelativePath($temporaryRoot, $_.FullName).Replace([IO.Path]::DirectorySeparatorChar, '/') } |
      Sort-Object
  )
  $stageManifest = [ordered]@{
    schemaVersion = 1
    packageKind = 'runtime-root-staging-only'
    applicationSourceIncluded = $false
    fullInstallerBuilt = $false
    node = [ordered]@{
      version = $nodeProbe.node
      sqliteEngineVersion = $nodeProbe.sqlite
      executablePath = 'node/node.exe'
      archiveSha256 = $lock.runtime.archiveSha256FromOfficialSignedShasums
      executableSha256 = $copiedNodeHash
      officialShasumsSignatureIndependentlyVerified = $nodeVerified
      shasumsVerification = $(if ($nodeVerified) { $nodeManifest.runtime.shasumsVerification } else { $null })
      includedNoticeFiles = @('node/LICENSE', 'node/README.md', 'node/CHANGELOG.md')
    }
    python = [ordered]@{
      version = $pythonProbe.pythonVersion
      platform = $pythonProbe.platform
      architecture = 'x64'
      executablePath = 'python/python.exe'
      sourceArchiveSha256 = $lock.replayParser.python.sha256FromOfficialRelease
      executableSha256 = $copiedPythonHash
      runtimeManifestSha256 = $pythonManifestHash
      parser = $lock.replayParser.parser.name
      parserVersion = $lock.replayParser.parser.version
      packages = $pythonProbe.packages
      wheelRecords = $pythonManifest.wheels
    }
    replayAdapterSmokeProbe = [ordered]@{
      status = 'pending'
      defaultInterpreterPath = 'python/python.exe'
      replayParserRuntimeStatus = 'pending'
      pythonLogParserStatus = 'pending'
    }
    gameDefinitions = [ordered]@{
      included = $false
      reason = 'Exact-build game-definition data with unresolved redistribution rights is intentionally excluded; production replay support still requires an approved local game-data source.'
    }
    includedLicenseFiles = $stageLicenseFiles
    excludedData = @('live databases', 'credentials', 'replays', 'python.log files', 'screenshots', 'backups', 'game-definition data')
    stagedAtUtc = [DateTime]::UtcNow.ToString('o')
    runtimeLockSha256 = (Get-FileHash -LiteralPath $lockPath -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  $stageManifestPath = Join-Path $temporaryRoot 'runtime-stage-manifest.json'
  [IO.File]::WriteAllText($stageManifestPath, ($stageManifest | ConvertTo-Json -Depth 10) + "`r`n", [System.Text.UTF8Encoding]::new($false))
  [IO.Directory]::Move($temporaryRoot, $outputPath)
  $outputCreatedByThisScript = $true

  $probePath = Join-Path $outputPath 'runtime-stage-probe.mjs'
  $probeCode = @"
import path from "node:path";
import { resolveReplayPythonExecutable } from "./src/replay/runtime-path.js";
import { createReplayParser } from "./src/replay/parser.js";
import { createPythonLogCandidateParser } from "./src/replay/python-log-candidate-parser.js";
const root = process.cwd();
delete process.env.DWBOT_REPLAY_PYTHON_EXECUTABLE;
const expectedPython = path.join(root, "python", "python.exe");
const resolvedPython = resolveReplayPythonExecutable({ environment: Object.create(null), platform: "win32" });
if (resolvedPython !== expectedPython) throw new Error("Default interpreter path did not resolve beside the application root.");
const replayParser = createReplayParser({ artifactRoot: root });
const replayStatus = await replayParser.getRuntimeStatus();
if (replayStatus.state !== "ready") throw new Error("Packaged replay parser runtime is not ready.");
const logParser = createPythonLogCandidateParser();
const logResult = await logParser.parse({ logBytes: Buffer.from("synthetic no-match runtime probe"), expectedArenaId: "314159", sourcePath: "python.log" });
if (logResult.status !== "unmatched") throw new Error("Packaged python.log parser did not return the synthetic unmatched result.");
process.stdout.write(JSON.stringify({ defaultPythonPath: "python/python.exe", replayRuntimeState: replayStatus.state, pythonLogState: logResult.status }));
"@
  [IO.File]::WriteAllText($probePath, $probeCode, [System.Text.UTF8Encoding]::new($false))
  $nodeTargetExe = Join-Path $outputPath 'node\node.exe'
  Push-Location $outputPath
  try {
    $probeOutput = (& $nodeTargetExe $probePath 2>&1 | Out-String).Trim()
    $probeExitCode = $LASTEXITCODE
  } finally {
    Pop-Location
    Remove-Item -LiteralPath $probePath -Force -ErrorAction SilentlyContinue
  }
  if ($probeExitCode -ne 0) { throw "Staged adapter smoke probe failed: $probeOutput" }
  $probeResult = $probeOutput | ConvertFrom-Json
  if ($probeResult.defaultPythonPath -ne 'python/python.exe' -or $probeResult.replayRuntimeState -ne 'ready' -or $probeResult.pythonLogState -ne 'unmatched') {
    throw 'Staged adapter smoke probe returned an unexpected result.'
  }
  $stageManifestPath = Join-Path $outputPath 'runtime-stage-manifest.json'
  $stageManifest = [IO.File]::ReadAllText($stageManifestPath) | ConvertFrom-Json
  $stageManifest.replayAdapterSmokeProbe.status = 'passed'
  $stageManifest.replayAdapterSmokeProbe.replayParserRuntimeStatus = $probeResult.replayRuntimeState
  $stageManifest.replayAdapterSmokeProbe.pythonLogParserStatus = $probeResult.pythonLogState
  [IO.File]::WriteAllText($stageManifestPath, ($stageManifest | ConvertTo-Json -Depth 10) + "`r`n", [System.Text.UTF8Encoding]::new($false))
  Write-Output ('Runtime-only application-root stage created: ' + $outputPath)
  Write-Output ('Node ' + $probeResult.replayRuntimeState + '; CPython 3.15.2 parser ' + $probeResult.pythonLogState + '; unlicensed game definitions excluded; installer not built.')
} catch {
  if ($outputCreatedByThisScript -and (Test-Path -LiteralPath $outputPath)) {
    $resolvedOutput = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $outputPath).Path)
    if ([IO.Path]::GetFullPath((Split-Path -Parent $resolvedOutput)) -ne $distRoot -or [IO.Path]::GetFileName($resolvedOutput) -ne [IO.Path]::GetFileName($outputPath)) {
      throw 'Refusing to remove a failed stage outside the exact newly created output directory.'
    }
    Remove-Item -LiteralPath $resolvedOutput -Recurse -Force
  }
  throw
} finally {
  if (Test-Path -LiteralPath $temporaryRoot) {
    $resolvedTemporary = [IO.Path]::GetFullPath((Resolve-Path -LiteralPath $temporaryRoot).Path)
    if ([IO.Path]::GetFullPath((Split-Path -Parent $resolvedTemporary)) -ne $distRoot -or
        -not [IO.Path]::GetFileName($resolvedTemporary).StartsWith('.dwbot-runtime-root-stage-')) {
      throw 'Refusing to clean a temporary stage outside its exact generated directory.'
    }
    Remove-Item -LiteralPath $resolvedTemporary -Recurse -Force
  }
}
