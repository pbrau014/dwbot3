# STATUS: NOT EXECUTED BY THE AGENT
# Path (repository-relative): tests/windows-env.Tests.ps1
# Path (full): C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3\tests\windows-env.Tests.ps1
# Purpose: Read-only Windows, PowerShell, Node.js, Python, Git remote, and temp-path diagnostics.
# Prerequisites/elevation: Windows PowerShell 5.1+ or PowerShell 7+, Pester 5+, Node.js 26.13.1,
# Python, and Git; administrator elevation is not required.
# Effects: Reads OS/runtime versions, the origin URL, and path metadata; invokes only version and Git
# remote inspection commands. It does not change host or repository state.
# Risk/rollback: No intended changes; no rollback is needed.
# Exact manual command: Invoke-Pester -Path .\tests\windows-env.Tests.ps1 -CI -Output Detailed
# Expected output: All read-only environment diagnostic tests pass; no host configuration is changed.

BeforeAll {
    $script:DwbotRepoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))

    $temporaryDirectory = $env:TEMP
    if ([string]::IsNullOrWhiteSpace($temporaryDirectory)) { $temporaryDirectory = $env:TMP }
    if ([string]::IsNullOrWhiteSpace($temporaryDirectory)) { $temporaryDirectory = [IO.Path]::GetTempPath() }
    try { $script:DwbotTempRoot = [IO.Path]::GetFullPath($temporaryDirectory) }
    catch { $script:DwbotTempRoot = $null }

    $oneDriveDirectory = $env:OneDrive
    if ([string]::IsNullOrWhiteSpace($oneDriveDirectory)) { $oneDriveDirectory = $env:OneDriveConsumer }
    if ([string]::IsNullOrWhiteSpace($oneDriveDirectory)) { $oneDriveDirectory = $env:OneDriveCommercial }
    try {
        $script:DwbotOneDriveRoot = if ([string]::IsNullOrWhiteSpace($oneDriveDirectory)) {
            $null
        } else {
            [IO.Path]::GetFullPath($oneDriveDirectory)
        }
    } catch { $script:DwbotOneDriveRoot = $null }
}

Describe 'DWbot3 read-only Windows environment diagnostics' {
    It 'runs on Windows 10 or later' {
        [Environment]::OSVersion.Platform | Should -Be ([PlatformID]::Win32NT)
        ([Environment]::OSVersion.Version.Major -ge 10) | Should -BeTrue
    }

    It 'runs under PowerShell 5.1 or later' {
        $version = $PSVersionTable.PSVersion
        (($version.Major -gt 5) -or ($version.Major -eq 5 -and $version.Minor -ge 1)) | Should -BeTrue
    }

    It 'can resolve the pinned Node.js runtime' {
        $node = Get-Command node.exe -ErrorAction SilentlyContinue
        $node | Should -Not -BeNullOrEmpty
        $versionOutput = if ($node) { & $node.Source --version 2>&1 } else { '' }
        $nodeExitCode = if ($node) { $LASTEXITCODE } else { -1 }
        $nodeExitCode | Should -Be 0
        "$versionOutput".Trim() | Should -BeExactly 'v26.13.1'
    }

    It 'can resolve and invoke Python' {
        $python = Get-Command python.exe -ErrorAction SilentlyContinue
        $python | Should -Not -BeNullOrEmpty
        $versionOutput = if ($python) { & $python.Source --version 2>&1 } else { '' }
        $pythonExitCode = if ($python) { $LASTEXITCODE } else { -1 }
        $pythonExitCode | Should -Be 0
        "$versionOutput".Trim() | Should -Match '^Python \d+\.\d+(\.\d+)?'
    }

    It 'resolves the local DWbot3 repository and validates origin when configured' {
        $git = Get-Command git.exe -ErrorAction SilentlyContinue
        $git | Should -Not -BeNullOrEmpty
        $repoRoot = $script:DwbotRepoRoot
        $repoRoot | Should -Not -BeNullOrEmpty
        $resolvedRoot = if ($git -and $repoRoot) {
            & $git.Source -C $repoRoot rev-parse --show-toplevel 2>$null
        } else {
            ''
        }
        $gitExitCode = if ($git -and $repoRoot) { $LASTEXITCODE } else { -1 }
        $gitExitCode | Should -Be 0
        [IO.Path]::GetFullPath("$resolvedRoot".Trim()) | Should -BeExactly $repoRoot

        if ($git -and $repoRoot) {
            $remoteNames = @(& $git.Source -C $repoRoot remote 2>$null)
            if ($LASTEXITCODE -eq 0 -and $remoteNames -contains 'origin') {
                $remote = & $git.Source -C $repoRoot remote get-url origin 2>$null
                $LASTEXITCODE | Should -Be 0
                "$remote".Trim() | Should -Match '^https://github\.com/pbrau014/dwbot3(?:\.git)?$'
            }
        }
    }

    It 'keeps the system temporary directory outside the repository and OneDrive root' {
        $workspace = $script:DwbotRepoRoot
        $tempRoot = $script:DwbotTempRoot
        $workspace | Should -Not -BeNullOrEmpty
        $tempRoot | Should -Not -BeNullOrEmpty
        if ([string]::IsNullOrWhiteSpace($workspace) -or [string]::IsNullOrWhiteSpace($tempRoot)) {
            return
        }
        $workspace = $workspace.TrimEnd([char[]]@('\', '/'))
        $tempPath = $tempRoot.TrimEnd([char[]]@('\', '/'))
        $workspace | Should -Match '[\\/]dwbot3$'
        $underWorkspace = $tempPath.Equals($workspace, [StringComparison]::OrdinalIgnoreCase) -or
            $tempPath.StartsWith(($workspace + [IO.Path]::DirectorySeparatorChar), [StringComparison]::OrdinalIgnoreCase)
        $underWorkspace | Should -BeFalse

        $oneDriveRoot = $script:DwbotOneDriveRoot
        if (-not $oneDriveRoot) {
            $match = [regex]::Match(
                $workspace,
                '^(?<root>.*?[\\/]OneDrive)(?:[\\/]|$)',
                [Text.RegularExpressions.RegexOptions]::IgnoreCase
            )
            if ($match.Success) { $oneDriveRoot = $match.Groups['root'].Value }
        }
        if ($oneDriveRoot) {
            $oneDriveRoot = ([IO.Path]::GetFullPath($oneDriveRoot)).TrimEnd([char[]]@('\', '/'))
            $underOneDrive = $tempPath.Equals($oneDriveRoot, [StringComparison]::OrdinalIgnoreCase) -or
                $tempPath.StartsWith(($oneDriveRoot + [IO.Path]::DirectorySeparatorChar), [StringComparison]::OrdinalIgnoreCase)
            $underOneDrive | Should -BeFalse
        }
    }
}
