#Requires -Version 5.1
<#
.SYNOPSIS
    Manually installs the reviewed DWbot3 local pre-commit safety hook.
.NOTES
    STATUS: NOT EXECUTED BY THE AGENT. This changes .git/hooks/pre-commit only when -Install is supplied.
    Existing hooks are never overwritten unless -ReplaceExisting is also supplied.
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [switch]$Install,
    [switch]$ReplaceExisting,
    [string]$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$expectedRoot = 'C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3'
$resolvedRoot = (Resolve-Path -LiteralPath $RepoRoot).Path.TrimEnd('\','/')
if ($resolvedRoot -ne $expectedRoot) { throw "RepoRoot must be exactly $expectedRoot" }
$gitMetadata = Join-Path $resolvedRoot '.git'
if (-not (Test-Path -LiteralPath $gitMetadata -PathType Container)) { throw 'A normal .git directory is required; Git worktrees are prohibited.' }
$actualRemote = (& git -C $resolvedRoot remote get-url origin 2>$null | Select-Object -First 1)
if ($LASTEXITCODE -ne 0 -or $actualRemote -ne 'https://github.com/pbrau014/dwbot3.git') { throw "origin remote mismatch: $actualRemote" }
$hookSource = Join-Path $resolvedRoot 'git-hooks\pre-commit'
$hookDirectory = Join-Path $resolvedRoot '.git\hooks'
$hookTarget = Join-Path $hookDirectory 'pre-commit'
if (-not (Test-Path -LiteralPath $hookSource -PathType Leaf)) { throw "Hook source missing: $hookSource" }
if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot '.git'))) { throw 'Repository .git metadata not found.' }
if (Test-Path -LiteralPath $hookTarget -PathType Leaf) {
    if (-not $ReplaceExisting) { throw "Existing hook preserved. Review it, then rerun with -ReplaceExisting only if you intend to replace it: $hookTarget" }
}
if (-not $Install) {
    Write-Host "PREVIEW ONLY. Would install $hookSource -> $hookTarget"
    Write-Host 'Pass -Install -Confirm to perform the manual installation.'
    return
}
if ($PSCmdlet.ShouldProcess($hookTarget, 'Install DWbot3 safety hook')) {
    if (-not (Test-Path -LiteralPath $hookDirectory)) { New-Item -ItemType Directory -Path $hookDirectory | Out-Null }
    if (Test-Path -LiteralPath $hookTarget) {
        $backup = "$hookTarget.dwbot3-backup-$(Get-Date -Format yyyyMMdd-HHmmss)"
        Copy-Item -LiteralPath $hookTarget -Destination $backup
        Write-Host "Existing hook backed up to $backup"
    }
    Copy-Item -LiteralPath $hookSource -Destination $hookTarget
    Write-Host "Hook installed: $hookTarget"
    Write-Host 'Verify Git Bash execution permissions and test in a disposable repository before relying on this guard.'
}
