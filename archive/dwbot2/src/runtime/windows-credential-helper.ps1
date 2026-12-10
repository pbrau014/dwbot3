$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$nativeSource = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class DwbotCredentialNative {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Credential {
        public uint Flags; public uint Type;
        [MarshalAs(UnmanagedType.LPWStr)] public string TargetName;
        [MarshalAs(UnmanagedType.LPWStr)] public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize; public IntPtr CredentialBlob; public uint Persist;
        public uint AttributeCount; public IntPtr Attributes;
        [MarshalAs(UnmanagedType.LPWStr)] public string TargetAlias;
        [MarshalAs(UnmanagedType.LPWStr)] public string UserName;
    }
    [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)] private static extern bool CredWrite(ref Credential credential, uint flags);
    [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)] private static extern bool CredRead(string target, uint type, uint flags, out IntPtr credentialPtr);
    [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)] private static extern bool CredDelete(string target, uint type, uint flags);
    [DllImport("advapi32.dll")] private static extern void CredFree(IntPtr buffer);
    public static bool Write(string target, string secret, out int error) {
        byte[] bytes = Encoding.Unicode.GetBytes(secret); IntPtr blob = IntPtr.Zero;
        try {
            if (bytes.Length > 2560) { error = 87; return false; }
            blob = Marshal.AllocHGlobal(Math.Max(bytes.Length, 1));
            Marshal.Copy(bytes, 0, blob, bytes.Length);
            Credential credential = new Credential { Type = 1, TargetName = target,
                Comment = "DWBOT local application credential", CredentialBlobSize = (uint)bytes.Length,
                CredentialBlob = blob, Persist = 2, UserName = "DWBOT" };
            bool ok = CredWrite(ref credential, 0); error = ok ? 0 : Marshal.GetLastWin32Error(); return ok;
        } finally {
            if (blob != IntPtr.Zero) {
                for (int i = 0; i < bytes.Length; i++) Marshal.WriteByte(blob, i, 0);
                Marshal.FreeHGlobal(blob);
            }
            Array.Clear(bytes, 0, bytes.Length);
        }
    }
    public static bool Read(string target, out string secret, out int error) {
        secret = null; IntPtr credentialPtr;
        if (!CredRead(target, 1, 0, out credentialPtr)) { error = Marshal.GetLastWin32Error(); return false; }
        try {
            Credential credential = (Credential)Marshal.PtrToStructure(credentialPtr, typeof(Credential));
            if (credential.CredentialBlobSize > 2560) { error = 13; return false; }
            int size = checked((int)credential.CredentialBlobSize); byte[] bytes = new byte[size];
            try {
                if (size > 0) Marshal.Copy(credential.CredentialBlob, bytes, 0, size);
                secret = Encoding.Unicode.GetString(bytes); error = 0; return true;
            } finally { Array.Clear(bytes, 0, bytes.Length); }
        } finally { CredFree(credentialPtr); }
    }
    public static bool Exists(string target, out bool present, out int error) {
        present = false; IntPtr credentialPtr;
        if (!CredRead(target, 1, 0, out credentialPtr)) {
            error = Marshal.GetLastWin32Error();
            if (error == 1168) { error = 0; return true; }
            return false;
        }
        try { present = true; error = 0; return true; }
        finally { CredFree(credentialPtr); }
    }
    public static bool Delete(string target, out int error) {
        bool ok = CredDelete(target, 1, 0); error = ok ? 0 : Marshal.GetLastWin32Error(); return ok || error == 1168;
    }
}
'@
$request = $null
$nativeCode = 0
$nativeReady = $false
try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json -ErrorAction Stop
      if ($request.key -notin @('discord-bot-token', 'dwbot-discord-token-verification', 'ocr-space-api-key', 'azure-document-intelligence-key', 'participant-feed-publisher-token', 'participant-operation-relay-token', 'discord-replay-intake-webhook-url', 'participant-snapshot-signing-private-key') -and $request.key -cnotmatch '^participant-snapshot-sequence-[A-Z0-9][A-Z0-9_-]{0,39}$') { throw 'invalid_request' }
    # The packaged development launcher uses a distinct local profile.
    # Do not let it fall back to credentials used by existing production installs.
    $prefix = 'DWBOT/DWBOT.Local/'
    $mode = $env:DWBOT_MSIX_MODE
    $family = $env:DWBOT_MSIX_PACKAGE_FAMILY
    $role = $env:DWBOT_MSIX_LAUNCHER_ROLE
    if ($null -ne $mode -or $null -ne $family -or $null -ne $role) {
        if ($role -cnotin @('administrator', 'reader')) { throw 'invalid_request' }
        if ($mode -ceq 'dev' -and $family -imatch '^DWBOT\.DevTest_[a-z0-9]{13}$') {
            $prefix = 'DWBOT/DWBOT.MsixDevTest/'
        } elseif ($mode -ceq 'prod' -and $family -ieq 'dwbot.dwbot_nm40pedy35taa') {
            # Preserve the established production/EXE/Portable credential names.
        } else { throw 'invalid_request' }
    }
    $target = $prefix + $request.key
    $null = Add-Type -TypeDefinition $nativeSource -Language CSharp
    $nativeReady = $true
    switch ($request.action) {
        'set' {
            if (-not ($request.secret -is [string]) -or $request.secret.Length -lt 1 -or $request.secret.Length -gt 1200) { throw 'invalid_request' }
            $ok = [DwbotCredentialNative]::Write($target, $request.secret, [ref]$nativeCode)
            if (-not $ok) { throw 'credential_write_failed' }
            $response = @{ ok = $true }
        }
        'get' {
            $secret = $null
            $ok = [DwbotCredentialNative]::Read($target, [ref]$secret, [ref]$nativeCode)
            if (-not $ok -and $nativeCode -ne 1168) { throw 'credential_read_failed' }
            $encoded = if ($ok) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($secret)) } else { $null }
            $response = @{ ok = $true; secretBase64 = $encoded }
            $secret = $null
        }
        'exists' {
            $present = $false
            $ok = [DwbotCredentialNative]::Exists($target, [ref]$present, [ref]$nativeCode)
            if (-not $ok) { throw 'credential_read_failed' }
            $response = @{ ok = $true; present = $present }
        }
        'delete' {
            $ok = [DwbotCredentialNative]::Delete($target, [ref]$nativeCode)
            if (-not $ok) { throw 'credential_delete_failed' }
            $response = @{ ok = $true }
        }
        default { throw 'invalid_request' }
    }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $response -Compress))
    exit 0
} catch {
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject @{ ok = $false; errorCode = 'credential_manager_operation_failed'; nativeCode = $nativeCode; nativeReady = $nativeReady } -Compress))
    exit 1
}
