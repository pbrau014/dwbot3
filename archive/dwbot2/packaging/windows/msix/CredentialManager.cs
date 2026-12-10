using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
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
    private static readonly Regex KeyPattern = new Regex(
        @"\A(?:discord-bot-token|dwbot-discord-token-verification|ocr-space-api-key|azure-document-intelligence-key|participant-feed-publisher-token|participant-operation-relay-token|discord-replay-intake-webhook-url|participant-snapshot-signing-private-key|participant-snapshot-sequence-[A-Z0-9][A-Z0-9_-]{0,39})\z",
        RegexOptions.CultureInvariant);

    private static string CredentialTarget(string key) {
        if (key == null || !KeyPattern.IsMatch(key)) throw new ArgumentException();
        string role = Environment.GetEnvironmentVariable("DWBOT_MSIX_LAUNCHER_ROLE");
        string mode = Environment.GetEnvironmentVariable("DWBOT_MSIX_MODE");
        string family = Environment.GetEnvironmentVariable("DWBOT_MSIX_PACKAGE_FAMILY") ?? "";
        if (role != "administrator" && role != "reader") throw new ArgumentException();
        if (mode == "dev" && Regex.IsMatch(family, @"\ADWBOT\.DevTest_[a-z0-9]{13}\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
            return "DWBOT/DWBOT.MsixDevTest/" + key;
        if (mode == "prod" && string.Equals(family, "dwbot.dwbot_nm40pedy35taa", StringComparison.OrdinalIgnoreCase))
            return "DWBOT/DWBOT.Local/" + key;
        throw new ArgumentException();
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint SetThreadExecutionState(uint flags);

    private static int HoldSystemAwake() {
        const uint continuous = 0x80000000;
        const uint systemRequired = 1;
        if (SetThreadExecutionState(continuous | systemRequired) == 0) return 3;
        try {
            Console.Out.WriteLine("ready");
            return Console.In.Read() == -1 ? 0 : 2;
        } finally { SetThreadExecutionState(continuous); }
    }

    public static int Main(string[] args) {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        if (args.Length != 0) return args.Length == 1 && args[0] == "--hold-system-awake" ? HoldSystemAwake() : 2;
        try {
            var json = new JavaScriptSerializer { MaxJsonLength = 16384, RecursionLimit = 4 };
            char[] input = new char[16385];
            Dictionary<string, object> request;
            try {
                int length = Console.In.ReadBlock(input, 0, input.Length);
                if (length == input.Length) throw new ArgumentException();
                request = json.Deserialize<Dictionary<string, object>>(new string(input, 0, length));
            } finally { Array.Clear(input, 0, input.Length); }
            string target = CredentialTarget(request["key"] as string);
            var response = new Dictionary<string, object> { { "ok", true } };
            int error;
            switch (request["action"] as string) {
                case "set":
                    string value = request["secret"] as string;
                    if (string.IsNullOrEmpty(value) || value.Length > 1200 || !Write(target, value, out error)) throw new ArgumentException();
                    break;
                case "get":
                    string secret;
                    bool found = Read(target, out secret, out error);
                    if (!found && error != 1168) throw new InvalidOperationException();
                    byte[] bytes = found ? Encoding.UTF8.GetBytes(secret) : null;
                    try { response["secretBase64"] = found ? Convert.ToBase64String(bytes) : null; }
                    finally { if (bytes != null) Array.Clear(bytes, 0, bytes.Length); }
                    break;
                case "exists":
                    bool present;
                    if (!Exists(target, out present, out error)) throw new InvalidOperationException();
                    response["present"] = present;
                    break;
                case "delete":
                    if (!Delete(target, out error)) throw new InvalidOperationException();
                    break;
                default:
                    throw new ArgumentException();
            }
            Console.WriteLine(json.Serialize(response));
            return 0;
        } catch {
            Console.WriteLine("{\"ok\":false}");
            return 1;
        }
    }
}
