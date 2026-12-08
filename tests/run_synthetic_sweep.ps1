[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$node = Get-Command node.exe -ErrorAction Stop
Push-Location $projectRoot
try {
  & $node.Source 'tests/generate_synthetic_data.mjs'
  if ($LASTEXITCODE -ne 0) { throw "Synthetic data generation failed with exit code $LASTEXITCODE." }
  & $node.Source 'tests/run_synthetic_sweep.mjs'
  if ($LASTEXITCODE -ne 0) { throw "Synthetic submission sweep failed with exit code $LASTEXITCODE." }
} finally {
  Pop-Location
}
