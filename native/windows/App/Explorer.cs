using System.Runtime.InteropServices;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.ApplicationModel.DataTransfer;
using Windows.Storage;

namespace Crosstalk;

// Unpackaged desktop apps cannot register an MSIX ShareTarget. Explorer's Send to
// command passes the selection to the existing instance instead.
internal static class Explorer
{
    public static void SetEnabled(bool enabled)
    {
        string path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.SendTo), "Crosstalk draft.lnk");
        if (!enabled && !File.Exists(path)) return;
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true)!)!;
        dynamic link = shell.CreateShortcut(path);
        // Never overwrite or remove somebody else's shortcut.
        if (File.Exists(path) && (link.Arguments != "--share" ||
            !string.Equals(link.TargetPath, Environment.ProcessPath, StringComparison.OrdinalIgnoreCase)))
            throw new IOException();
        if (!enabled) { File.Delete(path); return; }
        link.TargetPath = Environment.ProcessPath!;
        link.Arguments = "--share";
        link.Description = "Add files to a Crosstalk draft";
        link.Save();
    }

    [DllImport("shell32", CharSet = CharSet.Unicode)]
    static extern nint CommandLineToArgvW(string arguments, out int count);
    [DllImport("kernel32")] static extern nint LocalFree(nint value);

    public static string[] Arguments(string? arguments)
    {
        if (string.IsNullOrEmpty(arguments)) return [];
        var start = CommandLineToArgvW("app " + arguments, out int count);
        if (start == 0) return [];
        try
        {
            var result = Enumerable.Range(1, count - 1)
                .Select(i => Marshal.PtrToStringUni(Marshal.ReadIntPtr(start, i * IntPtr.Size)) ?? "").ToArray();
            return result.Length > 0 && string.Equals(result[0], Environment.ProcessPath, StringComparison.OrdinalIgnoreCase)
                ? result[1..] : result;
        }
        finally { LocalFree(start); }
    }
}

internal sealed partial class Shell
{
    string[]? pendingFiles;
    public async void FromExplorer(string[] paths)
    {
        if (paths.Length is < 1 or > 20 || paths.Any(path => !Path.IsPathFullyQualified(path) || path.StartsWith(@"\\") ||
            path.Length < 4 || path[1] != ':' || path[2..].Contains(':') || path.Any(char.IsControl)))
        {
            NotifyFailure(paths.Length > 20 ? "Choose up to 20 files at a time." :
                "Choose files stored on this PC. Copy network files to this PC before adding them.");
            return;
        }
        if (legacyPage)
        {
            pendingFiles = null;
            NotifyFailure("Open a chat and attach the files there. Update Crosstalk on that computer to use Send to.");
            return;
        }
        if (!ready) { pendingFiles = paths; return; }
        pendingFiles = null;
        var panel = new ScrollViewer { MaxHeight = 300, Content = new TextBlock
            { Text = string.Join("\n", paths), TextWrapping = TextWrapping.Wrap } };
        if (!await Ask("Read these files to add to a draft?", panel, "Choose a chat")) return;
        try
        {
            if (paths.Any(Directory.Exists)) { await FolderInstructions(); return; }
            var items = new List<IStorageItem>();
            foreach (string path in paths) items.Add(await StorageFile.GetFileFromPathAsync(path));
            var package = new DataPackage();
            package.SetStorageItems(items, true);
            await ImportDraft(package.GetView());
        }
        catch { await Ask("Couldn't read the files", "Choose files available on this PC and try again."); }
    }
}
