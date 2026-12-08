#Requires -Version 5.1
<#
.SYNOPSIS
    Read-only DWbot3 local workspace diagnostics.
.NOTES
    STATUS: NOT EXECUTED BY THE AGENT — run manually from the canonical repo root.
    No host, Git, OneDrive, service, registry, firewall, credential, or file changes.
#>
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$expectedRoot = 'C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3'
$expectedRemote = 'https://github.com/pbrau014/dwbot3.git'
$root = (Get-Location).Path.TrimEnd('\','/')
Write-Host "Resolved CWD: $root"
Write-Host "Expected:     $expectedRoot"
if ($root -ne $expectedRoot) { Write-Warning 'CWD does not match canonical workspace.' }

$gitRoot = (& git rev-parse --show-toplevel 2>$null | Select-Object -First 1)
if ($LASTEXITCODE -eq 0) { Write-Host "Git root: $gitRoot" } else { Write-Warning 'Git root could not be determined.' }
$remote = (& git remote get-url origin 2>$null | Select-Object -First 1)
if ($LASTEXITCODE -eq 0) { Write-Host "origin:   $remote" } else { Write-Warning 'origin remote could not be determined.' }
if ($remote -ne $expectedRemote) { Write-Warning "origin does not match expected remote $expectedRemote" }
$branch = (& git branch --show-current 2>$null | Select-Object -First 1)
$head = (& git rev-parse HEAD 2>$null | Select-Object -First 1)
$status = (& git status --short --branch 2>$null)
Write-Host "Branch: $branch"
Write-Host "HEAD:   $head"
Write-Host 'Git status:'
$status | ForEach-Object { Write-Host "  $_" }

$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) { Write-Host "Node: $(& node --version) (expected target v26.13.1; do not auto-change)" } else { Write-Warning 'Node.js not found on PATH.' }
$npm = Get-Command npm -ErrorAction SilentlyContinue
if ($npm) { Write-Host "npm:  $(& npm --version)" } else { Write-Warning 'npm not found on PATH.' }
$python = Get-Command python -ErrorAction SilentlyContinue
if ($python) { Write-Host "Python: $(& python --version)" } else { Write-Warning 'Python not found on PATH.' }
$pester = Get-Module -ListAvailable -Name Pester | Sort-Object Version -Descending | Select-Object -First 1
if ($pester) { Write-Host "Pester available: $($pester.Version)" } else { Write-Warning 'Pester is not installed in this PowerShell environment.' }

$trackedDb = & git ls-files '*.db' '*.sqlite' '*.sqlite3' '*-wal' '*-shm' 2>$null
if ($trackedDb) { Write-Warning 'Tracked database/journal files found:'; $trackedDb | ForEach-Object { Write-Host "  $_" } }
else { Write-Host 'No tracked SQLite DB/WAL/SHM paths reported by Git.' }
Write-Host 'Read-only diagnostic complete. This does not prove provider or external reachability.'
