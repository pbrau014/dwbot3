using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Windows.ApplicationModel;

internal static class StartupTaskControl
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int GetCurrentPackagePath(ref uint length, StringBuilder path);

    private static void RequirePackageRoot()
    {
        uint length = 0;
        if (GetCurrentPackagePath(ref length, null) != 122 || length < 2 || length > 32768)
            throw new InvalidOperationException("Package identity required.");
        StringBuilder root = new StringBuilder((int)length);
        if (GetCurrentPackagePath(ref length, root) != 0 ||
            !String.Equals(Path.GetFullPath(root.ToString()).TrimEnd('\\'),
                Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Registered package root required.");
    }

    [MTAThread]
    private static int Main(string[] args)
    {
        try
        {
            if (args.Length != 1 || (args[0] != "query" && args[0] != "enable" && args[0] != "disable")) return 2;
            RequirePackageRoot();
            StartupTask task = StartupTask.GetAsync("DWBOTStartupTask").AsTask().GetAwaiter().GetResult();
            StartupTaskState state = task.State;
            // Respect Windows Settings and administrator policy. Never edit the registry.
            if (args[0] == "enable" && state == StartupTaskState.Disabled)
                task.RequestEnableAsync().AsTask().GetAwaiter().GetResult();
            else if (args[0] == "disable" && state == StartupTaskState.Enabled)
                task.Disable();
            task = StartupTask.GetAsync("DWBOTStartupTask").AsTask().GetAwaiter().GetResult();
            switch (task.State)
            {
                case StartupTaskState.Disabled: Console.WriteLine("disabled"); break;
                case StartupTaskState.DisabledByUser: Console.WriteLine("disabledByUser"); break;
                case StartupTaskState.Enabled: Console.WriteLine("enabled"); break;
                case StartupTaskState.DisabledByPolicy: Console.WriteLine("disabledByPolicy"); break;
                case StartupTaskState.EnabledByPolicy: Console.WriteLine("enabledByPolicy"); break;
                default: return 1;
            }
            return 0;
        }
        catch (Exception)
        {
            Console.Error.WriteLine("The packaged Windows startup task is unavailable.");
            return 1;
        }
    }
}
