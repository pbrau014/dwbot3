# STATUS: NOT EXECUTED BY THE AGENT
# Path: scripts/ops/setup-state5-host.ps1
# Full path: C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3\scripts\ops\setup-state5-host.ps1
# Purpose: Read-only review of the operator-created LOCALAPPDATA folders and ACLs;
#          optionally prompt for the existing DWBOT Credential Manager targets.
# Prerequisites: Windows PowerShell 5.1+, Node.js 26.13.1, current interactive user;
#                run from the canonical repository root. No elevation is required.
# Exact effects: Default execution only reads paths/ACLs and prints a SID fingerprint.
#                -StoreCredentials prompts for two supported values and writes them
#                through windows-credential-store.js for the current Windows user.
#                It does not create directories, alter ACLs, write files, or update pipeline state.
# Risk/rollback: Credential writes persist for the current user. To roll back, use the
#                reviewed Windows Credential Manager UI to remove only the named DWBOT
#                targets. This script never deletes credentials.
# Manual command (review only): .\scripts\ops\setup-state5-host.ps1
# Manual command (explicit credential opt-in): .\scripts\ops\setup-state5-host.ps1 -StoreCredentials -Confirm
# Expected output: db/logs existence and ACLs, a SHA-256 SID fingerprint, supported
#                  target names, and State 5 verification commands. No gate is approved by this script.

[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'High')]
param(
    [switch]$StoreCredentials
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$canonicalRoot = 'C:\Users\boo_t\OneDrive\Documents\GitHub\dwbot3'
$repositoryRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if (-not [string]::Equals($repositoryRoot, $canonicalRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw 'This script is restricted to the canonical dwbot3 workspace.'
}
if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) {
    throw 'State 5 host preparation requires Windows.'
}
if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    throw 'LOCALAPPDATA is unavailable; no host changes were made.'
}

$dataRoot = [System.IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'dwbot3'))
$localAppDataPath = [System.IO.Path]::GetFullPath($env:LOCALAPPDATA)
$localAppDataItem = Get-Item -LiteralPath $localAppDataPath -ErrorAction Stop
if (($localAppDataItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq [System.IO.FileAttributes]::ReparsePoint) {
    throw 'LOCALAPPDATA is a reparse point; storage path cannot be verified.'
}
$oneDriveRoots = @($env:OneDrive, $env:OneDriveCommercial, $env:OneDriveConsumer) |
    Where-Object { -not [string]::IsNullOrWhiteSpace($_) } |
    ForEach-Object { [System.IO.Path]::GetFullPath($_).TrimEnd('\') }
foreach ($oneDriveRoot in $oneDriveRoots) {
    $oneDrivePrefix = $oneDriveRoot + '\'
    if ([string]::Equals($dataRoot, $oneDriveRoot, [System.StringComparison]::OrdinalIgnoreCase) -or
        $dataRoot.StartsWith($oneDrivePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw 'LOCALAPPDATA\dwbot3 resolves inside OneDrive; no host changes were made.'
    }
}

$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
if ($null -eq $identity.User) {
    throw 'The current Windows SID is unavailable; no host changes were made.'
}
$currentSid = $identity.User.Value
$sha256 = [System.Security.Cryptography.SHA256]::Create()
try {
    $sidBytes = [System.Text.Encoding]::UTF8.GetBytes($currentSid)
    try {
        $sidFingerprint = ([System.BitConverter]::ToString($sha256.ComputeHash($sidBytes))).Replace('-', '').ToLowerInvariant()
    }
    finally {
        [System.Array]::Clear($sidBytes, 0, $sidBytes.Length)
    }
}
finally {
    $sha256.Dispose()
}
$identity.Dispose()
$identity = $null

Write-Output "Local data root: $dataRoot"
Write-Output "Current-account SID fingerprint (SHA-256; raw SID omitted): $sidFingerprint"
Write-Output 'Credential context is the current Windows user; runtime validation is performed by windows-account-context.js.'

$broadAccessSids = @('S-1-1-0', 'S-1-5-11', 'S-1-5-32-545')
$dataDirectories = @(
    $dataRoot,
    (Join-Path $dataRoot 'db'),
    (Join-Path $dataRoot 'logs')
)
foreach ($directoryPath in $dataDirectories) {
    if (-not (Test-Path -LiteralPath $directoryPath -PathType Container)) {
        throw "Required directory is missing: $directoryPath. This script will not create it."
    }
    $directoryItem = Get-Item -LiteralPath $directoryPath -Force
    if (($directoryItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq [System.IO.FileAttributes]::ReparsePoint) {
        throw "A data directory is a reparse point: $directoryPath."
    }

    $acl = Get-Acl -LiteralPath $directoryPath
    Write-Output "Directory: $directoryPath"
    Write-Output "Owner: $($acl.Owner)"
    $currentUserAllowed = $false
    foreach ($rule in $acl.Access) {
        try {
            $ruleSid = if ($rule.IdentityReference -is [System.Security.Principal.SecurityIdentifier]) {
                $rule.IdentityReference
            }
            else {
                $rule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier])
            }
        }
        catch {
            throw "Could not resolve an ACL identity for $directoryPath; credential storage is blocked."
        }

        Write-Output ("ACL: {0} | {1} | {2} | inherited={3}" -f
            $rule.IdentityReference, $rule.AccessControlType, $rule.FileSystemRights, $rule.IsInherited)
        if ($rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow) {
            if ($ruleSid.Value -eq $currentSid) {
                $currentUserAllowed = $true
            }
            if ($ruleSid.Value -in $broadAccessSids) {
                throw "A broad principal has an allow rule on $directoryPath; credential storage is blocked."
            }
        }
    }
    if (-not $currentUserAllowed) {
        throw "The current user has no explicit or inherited allow rule on $directoryPath; credential storage is blocked."
    }
}

$credentialTargets = @(
    [pscustomobject]@{
        Name = 'cloudflare-tunnel-token'
        Label = 'Cloudflare named-Tunnel token (not a general Cloudflare API/DDNS token)'
    },
    [pscustomobject]@{
        Name = 'participant-snapshot-signing-private-key'
        Label = 'Participant snapshot signing private key'
    }
)

Write-Output 'Supported credential targets:'
foreach ($target in $credentialTargets) {
    Write-Output ("  {0} - {1}" -f $target.Name, $target.Label)
}
Write-Output 'No separate cloudflare-api-token or Tailscale tunnel-secret target exists in windows-credential-store.js; this script will not mislabel or store those values.'

if (-not $StoreCredentials) {
    Write-Output 'Read-only review complete. No credentials were prompted for or stored.'
}
else {
    $nodeCommand = Get-Command 'node.exe' -CommandType Application -ErrorAction Stop
    $nodeVersion = (& $nodeCommand.Source --version).Trim()
    if ($nodeVersion -ne 'v26.13.1') {
        throw "Expected Node.js v26.13.1, found $nodeVersion; credential storage is blocked."
    }
    $storeModulePath = Join-Path $repositoryRoot 'src\runtime\windows-credential-store.js'
    if (-not (Test-Path -LiteralPath $storeModulePath -PathType Leaf)) {
        throw 'The reviewed Windows credential-store module is missing; credential storage is blocked.'
    }

    $nodeStoreScript = @'
import { pathToFileURL } from 'node:url';
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
try {
  const request = JSON.parse(raw);
  const allowed = new Set(['cloudflare-tunnel-token', 'participant-snapshot-signing-private-key']);
  if (!request || !allowed.has(request.key) || typeof request.secret !== 'string') throw new Error();
  const { createWindowsCredentialStore } = await import(pathToFileURL(process.argv[1]));
  await createWindowsCredentialStore().set(request.key, request.secret);
  process.stdout.write('{"ok":true}\n');
} catch {
  process.stdout.write('{"ok":false}\n');
  process.exitCode = 1;
}
'@

    foreach ($target in $credentialTargets) {
        $description = "Windows Credential Manager target '$($target.Name)' for the current user"
        if (-not $PSCmdlet.ShouldProcess($description, 'Store DWBOT credential')) {
            continue
        }

        $secureValue = Read-Host -AsSecureString -Prompt "Enter $($target.Label) (empty value skips)"
        if ($secureValue.Length -eq 0) {
            $secureValue.Dispose()
            Write-Output "Skipped target $($target.Name)."
            continue
        }
        if ($secureValue.Length -gt 1200) {
            $secureValue.Dispose()
            throw "Value exceeds the supported credential length for $($target.Name)."
        }

        $securePointer = [System.IntPtr]::Zero
        $plainValue = $null
        $payloadJson = $null
        try {
            $securePointer = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureValue)
            $plainValue = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($securePointer)
            $payloadJson = ConvertTo-Json -Compress -InputObject @{
                key = $target.Name
                secret = $plainValue
            }
            $nodeOutput = $payloadJson | & $nodeCommand.Source --input-type=module -e $nodeStoreScript $storeModulePath 2>$null
            $nodeExitCode = $LASTEXITCODE
            $payloadJson = $null
            $plainValue = $null
            if ($nodeExitCode -ne 0) {
                throw "Credential storage failed for target $($target.Name); secret contents were not displayed."
            }
            $response = ($nodeOutput -join "`n") | ConvertFrom-Json -ErrorAction Stop
            if ($response.ok -ne $true) {
                throw "Credential storage failed for target $($target.Name); secret contents were not displayed."
            }
            Write-Output "Stored target $($target.Name) in the current user's Windows Credential Manager."
        }
        catch {
            $payloadJson = $null
            $plainValue = $null
            throw "Credential storage failed for target $($target.Name); secret contents were not displayed."
        }
        finally {
            if ($securePointer -ne [System.IntPtr]::Zero) {
                [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($securePointer)
            }
            $secureValue.Dispose()
        }
    }
}

Write-Output 'Manual verification commands for the operator (run only when State 5 acceptance is authorized):'
Write-Output '  python -m pytest -q'
Write-Output '  node --test tests/contracts/node/contract-protocol-v1.test.mjs'
Write-Output '  Invoke-Pester -Path .\tests\windows-env.Tests.ps1 -CI -Output Detailed'
Write-Output '  node scripts/validate-pipeline-state.mjs --for STATE_5'
Write-Output 'These commands do not perform external acceptance or approve GATE_5; record those results and approval manually.'
