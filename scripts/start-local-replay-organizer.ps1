param(
  [string]$ApplicationRoot = (Join-Path $env:LOCALAPPDATA 'Programs\DWBOT'),
  [string]$GameDirectory = 'C:\Games\World_of_Warships',
  [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$tool = Join-Path $project 'data\tools\replayshark-v1.1.3\replayshark.exe'
$definitions = Join-Path $project 'data\reference\game-data'
$launch = Join-Path $ApplicationRoot 'launch-dwbot.ps1'
foreach ($file in @($launch, (Join-Path $GameDirectory 'WorldOfWarships.exe'), $tool)) {
  if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required file missing $file" }
}
if ((Get-FileHash -LiteralPath $tool).Hash -ne 'ACA482564CF40B2B5877CAF0C9ABE9426174E16854DBE14DB7A3161089AFE362') {
  throw 'The local ReplayShark CLI differs from the verified v1.1.3 executable.'
}
$schema = Join-Path $definitions '13533378\battle-results-constants.source.json'
$provenance = Get-Content -LiteralPath (Join-Path $definitions '13533378\battle-results-constants.provenance.json') -Raw | ConvertFrom-Json
$digest = (Get-FileHash -LiteralPath $schema).Hash
if ($digest -ne '3b6a89314a81507b4f58a8de9b48731cefa70b37f62e32f482f655e802102e97' -or
    $provenance.sha256 -ne $digest -or $provenance.build -ne '13533378') { throw 'Game definition verification failed.' }
if ($CheckOnly) { Write-Output 'Verified launcher, game executable, ReplayShark and local build 13533378 definitions.'; return }
$settings = @{
  DWBOT_WOWS_GAME_DIR = (Resolve-Path -LiteralPath $GameDirectory).Path
  DWBOT_REPLAYSHARK_EXECUTABLE = $tool
  DWBOT_GAME_DATA_ROOT = $definitions
}
$previous = @{}
try {
  foreach ($name in $settings.Keys) {
    $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
    [Environment]::SetEnvironmentVariable($name, $settings[$name], 'Process')
  }
  & $launch
} finally {
  foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process') }
}
