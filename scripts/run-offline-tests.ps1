#Requires -Version 5.1
<#
.SYNOPSIS
    Runs already-installed offline DWbot3 contract and scaffolding tests.
.NOTES
    STATUS: NOT EXECUTED BY THE AGENT. This script does not install packages or execute other PowerShell files.
    Runtime target is Node.js 26.13.1. Run manually after dependency approval/setup.
#>
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$expectedNode = '26.13.1'
$actualNode = (& node --version).Trim().TrimStart('v')
if ($LASTEXITCODE -ne 0) { throw 'Node.js is unavailable.' }
if ($actualNode -ne $expectedNode) { throw "Node version mismatch. Expected $expectedNode; found $actualNode. Do not change the pin automatically." }

$nodeTestDir = Join-Path $PSScriptRoot '..\tests\contracts\node'
if (-not (Test-Path -LiteralPath (Join-Path $nodeTestDir 'node_modules\ajv'))) {
    throw 'AJV dependencies are not installed. No installation was attempted. Follow the approved setup instructions in docs/testing/test-plan.md.'
}
Push-Location $nodeTestDir
try { & node --test .\contract-protocol-v1.test.mjs; if ($LASTEXITCODE -ne 0) { throw 'Node contract tests failed.' } }
finally { Pop-Location }

$pythonTestDir = Join-Path $PSScriptRoot '..\tests\contracts\python'
& python -m pytest $pythonTestDir -q
if ($LASTEXITCODE -ne 0) { throw 'Python contract tests failed or dependencies are missing.' }

Write-Host 'Contract tests completed. Track 1/2/3 TODO scaffolds are not production acceptance passes.' -ForegroundColor Green
