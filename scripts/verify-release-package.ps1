[CmdletBinding()]
param([Parameter(Mandatory)][string]$PackagePath, [switch]$ScanWithDefender, [switch]$VerifyStartup)

$ErrorActionPreference = 'Stop'
$package = Get-Item -LiteralPath $PackagePath
if ($package.PSIsContainer -or $package.Extension -ne '.zip') { throw 'Choose a portable ZIP file.' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('dwbot-release-check-' + [guid]::NewGuid())
try {
  $archive = [IO.Compression.ZipFile]::OpenRead($package.FullName)
  try {
    $entries = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in $archive.Entries) {
      $name = $entry.FullName.Replace('\','/')
      if ($name -match '(^/|:|(^|/)\.\.?(/|$)|(^|/)\.(git|env)([./]|$)|\.(pfx|p12|key|pem)$|(^|/)(secrets?|tests?)(/|$))' -or !$entries.Add($name)) {
        throw 'The archive contains a duplicate path, unsafe path, private material, or test content.'
      }
    }
    foreach ($required in @('HOW_TO_RUN.md','LICENSE','PRIVACY.md','BUILD_INFO.json','PORTABLE-MANIFEST.json','dev-signing.cer','app/application-stage-manifest.json','app/node/node.exe')) {
      if (!$entries.Contains($required)) { throw "The archive is missing $required." }
    }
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
