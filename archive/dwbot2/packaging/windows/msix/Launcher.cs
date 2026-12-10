using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class Launcher
{
    private const int InsufficientBuffer = 122;
    private const string DevFamilyPrefix = "DWBOT.DevTest_";
#if READER
    private const string Role = "reader";
    private const string EntryPoint = @"src\runtime\participant-viewer.js";
#else
    private const string Role = "administrator";
    private const string EntryPoint = @"src\runtime\start.js";
#endif

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int GetCurrentPackagePath(ref uint length, StringBuilder path);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int GetCurrentPackageFamilyName(ref uint length, StringBuilder name);

    private delegate int PackageString(ref uint length, StringBuilder value);

    private static string ReadPackageString(PackageString read)
    {
        uint length = 0;
        if (read(ref length, null) != InsufficientBuffer || length < 2 || length > 32768)
            throw new InvalidOperationException("A valid MSIX package identity is required.");
        StringBuilder value = new StringBuilder((int)length);
        if (read(ref length, value) != 0 || value.Length == 0)
            throw new InvalidOperationException("The MSIX package identity is unavailable.");
        return value.ToString();
    }

    private static string LocalAbsolutePath(string value)
    {
        if (String.IsNullOrEmpty(value) || value.Length < 3 || value[1] != ':' || value[2] != '\\' ||
            !Char.IsLetter(value[0]) || value.IndexOf('"') >= 0)
            throw new InvalidOperationException("A local absolute Windows path is required.");
        return Path.GetFullPath(value);
    }

    private static void RemoveRuntimeOverrides(ProcessStartInfo start)
    {
        List<string> remove = new List<string>();
        foreach (string key in start.EnvironmentVariables.Keys)
        {
            if (key.StartsWith("DWBOT_", StringComparison.OrdinalIgnoreCase) ||
                key.StartsWith("NODE_", StringComparison.OrdinalIgnoreCase) ||
                key.StartsWith("PYTHON", StringComparison.OrdinalIgnoreCase))
                remove.Add(key);
        }
        foreach (string key in remove) start.EnvironmentVariables.Remove(key);
    }

    private static int Main()
    {
        try
        {
            string root = LocalAbsolutePath(ReadPackageString(GetCurrentPackagePath));
            string family = ReadPackageString(GetCurrentPackageFamilyName);
            if (!String.Equals(root.TrimEnd('\\'), AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'),
                StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("The launcher is outside its registered package root.");
            bool development = family.StartsWith(DevFamilyPrefix, StringComparison.OrdinalIgnoreCase);
            string node = Path.Combine(root, @"node\node.exe");
            string entry = Path.Combine(root, EntryPoint);
            if (!File.Exists(node) || !File.Exists(entry))
                throw new InvalidOperationException("The package runtime or entry point is missing.");

            string local = LocalAbsolutePath(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData,
                Environment.SpecialFolderOption.DoNotVerify));
            string windows = LocalAbsolutePath(Environment.GetFolderPath(Environment.SpecialFolder.Windows));
            ProcessStartInfo start = new ProcessStartInfo(node, "\"" + entry + "\"");
            start.WorkingDirectory = root;
            start.UseShellExecute = false;
            start.CreateNoWindow = false;
            RemoveRuntimeOverrides(start);
            start.EnvironmentVariables["LOCALAPPDATA"] = development ? Path.Combine(local, "DWBOT-MSIX-DevTest") : local;
            start.EnvironmentVariables["PATH"] = Path.Combine(windows, "System32") + ";" + windows;
            start.EnvironmentVariables["DWBOT_MSIX_PACKAGE_FAMILY"] = family;
            start.EnvironmentVariables["DWBOT_MSIX_MODE"] = development ? "dev" : "prod";
            start.EnvironmentVariables["DWBOT_MSIX_LAUNCHER_ROLE"] = Role;
#if READER
            string config = Path.Combine(root, "participant-config.json");
            if (!File.Exists(config)) throw new InvalidOperationException("The standalone Reader configuration is missing.");
            start.EnvironmentVariables["DWBOT_PARTICIPANT_CONFIG_PATH"] = config;
#endif
            // Keep the existing console shutdown path: Ctrl+C reaches the Node
            // process as well as this launcher. The launcher waits for its exit.
            ConsoleCancelEventHandler handler = delegate(object sender, ConsoleCancelEventArgs args) { args.Cancel = true; };
            Console.CancelKeyPress += handler;
            try
            {
                using (Process child = Process.Start(start))
                {
                    if (child == null) throw new InvalidOperationException("The bundled runtime could not be started.");
                    child.WaitForExit();
                    return child.ExitCode;
                }
            }
            finally { Console.CancelKeyPress -= handler; }
        }
        catch (Exception)
        {
            // Avoid including process arguments, credentials or arbitrary environment values in diagnostics.
            Console.Error.WriteLine("DWBOT could not start its packaged runtime. Check the installation and local DWBOT logs.");
            return 1;
        }
    }
}
