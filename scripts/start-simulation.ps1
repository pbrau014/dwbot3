[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'package.json') -PathType Leaf)) {
    throw 'Run this script from the DWBOT project folder.'
}
$node = Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1
$tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\')
$sessionId = [guid]::NewGuid().ToString('N')
$sessionRoot = Join-Path $tempRoot "dwbot-simulation-$sessionId"
$markerPath = Join-Path $sessionRoot '.dwbot-simulation-session'
$environmentNames = @('DWBOT_TEST_MODE', 'DWBOT_SIMULATION_MODE', 'DWBOT_DATA_DIR', 'DWBOT_LOG_DIRECTORY', 'DWBOT_BACKUP_DESTINATION')
$previousEnvironment = @{}
foreach ($name in $environmentNames) {
    $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

try {
    New-Item -ItemType Directory -Path $sessionRoot | Out-Null
    Set-Content -LiteralPath $markerPath -Value $sessionId -NoNewline -Encoding ascii
    New-Item -ItemType Directory -Path (Join-Path $sessionRoot 'data') | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $sessionRoot 'logs') | Out-Null
    $env:DWBOT_TEST_MODE = '1'
    $env:DWBOT_SIMULATION_MODE = '1'
    $env:DWBOT_DATA_DIR = Join-Path $sessionRoot 'data'
    $env:DWBOT_LOG_DIRECTORY = Join-Path $sessionRoot 'logs'
    $env:DWBOT_BACKUP_DESTINATION = Join-Path $sessionRoot 'backups'

    Push-Location $projectRoot
    try {
        & $node.Source 'src/runtime/start.js'
        if ($LASTEXITCODE -ne 0) { throw "DWBOT simulation exited with code $LASTEXITCODE." }
    } finally {
        Pop-Location
    }
} finally {
    foreach ($name in $environmentNames) {
        [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name], 'Process')
    }

    if (Test-Path -LiteralPath $sessionRoot -PathType Container) {
        $resolvedRoot = [System.IO.Path]::GetFullPath($sessionRoot).TrimEnd('\')
        $resolvedParent = [System.IO.Path]::GetDirectoryName($resolvedRoot).TrimEnd('\')
        $markerMatches = (Test-Path -LiteralPath $markerPath -PathType Leaf) -and
            ((Get-Content -LiteralPath $markerPath -Raw) -eq $sessionId)
        if ($resolvedParent -eq $tempRoot -and $resolvedRoot.EndsWith("dwbot-simulation-$sessionId", [StringComparison]::OrdinalIgnoreCase) -and $markerMatches) {
            Remove-Item -LiteralPath $resolvedRoot -Recurse -Force
        } else {
            Write-Warning 'Simulation data cleanup was skipped because the temporary folder could not be verified.'
        }
    }
}
