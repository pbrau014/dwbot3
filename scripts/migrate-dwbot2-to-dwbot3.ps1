#Requires -Version 5.1
<#
.SYNOPSIS
    Preview-first, copy-only import of eligible source files from DWbot2 into DWbot3.
.DESCRIPTION
    NOT EXECUTED BY THE AGENT. DWbot2 is read-only. DWbot3 is the only destination.
    The default run is a dry-run. To copy, explicitly pass -ExecuteCopy and confirm.
    Existing target files are NEVER overwritten. No Git operation, hook installation,
    package installation, host configuration, or source deletion is performed.
.NOTES
    STATUS: NOT EXECUTED BY THE AGENT — user must review and run manually.
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [string]$SourceRepo = 'C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot2',
    [string]$TargetRepo = 'C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3',
    [string]$ExpectedTargetRemote = 'https://github.com/pbrau014/dwbot3.git',
    [switch]$ExecuteCopy
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Resolve-RequiredDirectory([string]$Path, [string]$Label) {
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
        throw "$Label directory not found: $Path"
    }
    return (Resolve-Path -LiteralPath $Path).Path.TrimEnd('\','/')
}

$resolvedSource = Resolve-RequiredDirectory $SourceRepo 'Source repository'
$resolvedTarget = Resolve-RequiredDirectory $TargetRepo 'Target repository'
$expectedSource = 'C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot2'
$expectedTarget = 'C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3'
if ($resolvedSource -ne $expectedSource) { throw "Source path must be exactly $expectedSource" }
if ($resolvedTarget -ne $expectedTarget) { throw "Target path must be exactly $expectedTarget" }
if ($resolvedSource -eq $resolvedTarget) { throw 'Source and target must be different directories.' }

$sourceGit = Join-Path $resolvedSource '.git'
$targetGit = Join-Path $resolvedTarget '.git'
if (-not (Test-Path -LiteralPath $sourceGit -PathType Container)) { throw "Source must be a normal Git checkout with a .git directory (worktrees are prohibited): $resolvedSource" }
if (-not (Test-Path -LiteralPath $targetGit -PathType Container)) { throw "Target must be a normal Git checkout with a .git directory (worktrees are prohibited): $resolvedTarget" }

$actualRemote = (& git -C $resolvedTarget remote get-url origin 2>$null | Select-Object -First 1)
if ($LASTEXITCODE -ne 0 -or $actualRemote -ne $ExpectedTargetRemote) {
    throw "Target origin mismatch. Expected '$ExpectedTargetRemote'; received '$actualRemote'."
}

$starterMarker = Join-Path $resolvedTarget 'docs\architecture\pipeline-state.json'
if (-not (Test-Path -LiteralPath $starterMarker -PathType Leaf)) {
    throw "DWbot3 pipeline marker missing: $starterMarker. Extract this kit into the target root first."
}

# Exclude source-controlled metadata/configuration and generated/runtime data.
$excludedDirectories = @(
    '.git', '.github', '.vscode', '.idea', 'node_modules', '.tmp-test-db', '.tmp-test-workspaces',
    '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', 'coverage',
    'out', 'dist', 'build', 'release', 'support-bundles'
)
$excludedFilePatterns = @(
    '*.db', '*.sqlite', '*.sqlite3', '*.db-wal', '*.db-shm', '*.sqlite-wal', '*.sqlite-shm',
    '*-wal', '*-shm', '*.bak', '*.sqlite.bak-*', '*.log', 'support-bundle-*.zip',
    'support-bundle-*.json', '~$*'
)
$excludedExactFiles = @('.env')
$allowedEnvSamples = @('.env.example', '.env.template', '.env.sample')

$sourceFiles = Get-ChildItem -LiteralPath $resolvedSource -Recurse -File -Force -ErrorAction Stop
$plan = New-Object System.Collections.Generic.List[object]
$skipped = New-Object System.Collections.Generic.List[object]

foreach ($file in $sourceFiles) {
    if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        $skipped.Add([pscustomobject]@{ Path=$file.FullName; Reason='reparse point / symlink not copied' })
        continue
    }
    $relative = $file.FullName.Substring($resolvedSource.Length).TrimStart('\','/')
    $segments = $relative -split '[\\/]'
    $directorySegments = @()
    if ($segments.Length -gt 1) { $directorySegments = $segments[0..($segments.Length - 2)] }
    if (@($directorySegments | Where-Object { $excludedDirectories -contains $_ }).Count -gt 0) {
        $skipped.Add([pscustomobject]@{ Path=$relative; Reason='excluded directory' })
        continue
    }
    if ($excludedExactFiles -contains $file.Name -and $allowedEnvSamples -notcontains $file.Name) {
        $skipped.Add([pscustomobject]@{ Path=$relative; Reason='secret/environment file' })
        continue
    }
    if ($file.Name -like '.env.*' -and $allowedEnvSamples -notcontains $file.Name) {
        $skipped.Add([pscustomobject]@{ Path=$relative; Reason='secret/environment file' })
        continue
    }
    $patternMatch = $false
    foreach ($pattern in $excludedFilePatterns) {
        if ($file.Name -like $pattern) { $patternMatch = $true; break }
    }
    if ($patternMatch) {
        $skipped.Add([pscustomobject]@{ Path=$relative; Reason='database, backup, lock, log, or generated artifact' })
        continue
    }
    $destination = Join-Path $resolvedTarget $relative
    $fullDestination = [IO.Path]::GetFullPath($destination)
    $targetPrefix = $resolvedTarget + [IO.Path]::DirectorySeparatorChar
    if (-not $fullDestination.StartsWith($targetPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Path traversal detected for source file: $relative"
    }
    if (Test-Path -LiteralPath $destination) {
        $skipped.Add([pscustomobject]@{ Path=$relative; Reason='target file already exists; never overwrite' })
        continue
    }
    $plan.Add([pscustomobject]@{ Source=$file.FullName; RelativePath=$relative; Destination=$destination; Length=$file.Length })
}

Write-Host "DWbot2 -> DWbot3 IMPORT PREVIEW" -ForegroundColor Cyan
Write-Host "Source (read-only): $resolvedSource"
Write-Host "Target:             $resolvedTarget"
Write-Host "Expected remote:    $ExpectedTargetRemote"
Write-Host "Eligible new files: $($plan.Count)"
Write-Host "Skipped files:      $($skipped.Count)"
Write-Host ''
foreach ($item in $plan) { Write-Host ("COPY {0} ({1} bytes)" -f $item.RelativePath, $item.Length) }
foreach ($item in $skipped) { Write-Host ("SKIP {0} — {1}" -f $item.Path, $item.Reason) -ForegroundColor DarkYellow }

if (-not $ExecuteCopy) {
    Write-Host ''
    Write-Host 'DRY RUN ONLY. No files were copied.' -ForegroundColor Yellow
    Write-Host 'Review the complete list. To request the copy, run manually with -ExecuteCopy -Confirm.'
    return
}

if (-not $PSCmdlet.ShouldProcess($resolvedTarget, "Copy $($plan.Count) new source files from DWbot2 (source remains read-only)")) {
    Write-Host 'Copy cancelled. No files were copied.' -ForegroundColor Yellow
    return
}

$copied = 0
foreach ($item in $plan) {
    if (Test-Path -LiteralPath $item.Destination) {
        Write-Warning "Target appeared during copy; preserving it: $($item.RelativePath)"
        continue
    }
    $destinationDirectory = Split-Path -Path $item.Destination -Parent
    if (-not (Test-Path -LiteralPath $destinationDirectory -PathType Container)) {
        New-Item -ItemType Directory -Path $destinationDirectory -Force | Out-Null
    }
    Copy-Item -LiteralPath $item.Source -Destination $item.Destination -ErrorAction Stop
    $copied++
}

Write-Host ''
Write-Host "COPY COMPLETE: $copied new files copied; $($skipped.Count) files skipped." -ForegroundColor Green
Write-Host 'DWbot2 was not modified. No files were overwritten. No Git operations were performed.'
Write-Host 'Next: review git status and diffs manually, record evidence in docs/migration/seed-review-template.md, then await the next gate.'
