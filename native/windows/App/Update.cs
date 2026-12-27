using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using System.Diagnostics;
using System.Reflection;

namespace Crosstalk;

internal sealed partial class Shell
{
    static string Installed => typeof(App).Assembly.GetName().Version!.ToString(3);
    static string Build => typeof(App).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
        .FirstOrDefault(a => a.Key == "CrosstalkBuild")?.Value ?? "1";
    static readonly string Staging = Path.Combine(Diagnostics.Folder, "Installers");
    static bool updating;
    readonly StackPanel updates = new();

    InfoBar StartUpdate(CancellationTokenSource timeout)
    {
        var cancel = new Button { Content = "Cancel" };
        var progress = new InfoBar { IsClosable = false, IsOpen = true, Title = "Checking the Windows update…",
            ActionButton = cancel, VerticalAlignment = VerticalAlignment.Top };
        cancel.Click += (_, _) => { cancel.IsEnabled = false; timeout.Cancel(); };
        updates.Children.Add(progress);
        return progress;
    }

    async Task UpdateApp(string tag)
    {
        if (updating || !active || !ready || browser == null || !WindowsUpdate.ValidTag(tag)) return;
        updating = true;
        var current = browser;
        var sessionEnded = operations.Token;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(sessionEnded);

        var progress = StartUpdate(timeout);
        bool launched = false;
        string? path = null;
        try
        {
            using var checking = CancellationTokenSource.CreateLinkedTokenSource(timeout.Token);
            checking.CancelAfter(TimeSpan.FromSeconds(45));
            var release = await WindowsUpdate.CheckAsync(tag, Installed, checking.Token);
            if (!ready || browser != current || timeout.IsCancellationRequested) return;
            progress.IsOpen = false;
            string explanation = $"Crosstalk {release.Version} for Windows ({Math.Ceiling(release.Size / 1048576d)} MB) is available. " +
                "Crosstalk will check the download, quit and open the installer. Windows SmartScreen may warn about the unsigned publisher. " +
                "You can cancel before installation.";
            if (!await Ask("Update Crosstalk on this PC?", explanation, "Download and open installer") ||
                timeout.IsCancellationRequested) return;
            progress.Title = "Downloading and verifying Crosstalk…";
            progress.IsOpen = true;
            var folder = Directory.CreateDirectory(Path.Combine(Staging, Guid.NewGuid().ToString("N")));
            path = Path.Combine(folder.FullName, release.Name);
            await using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 81920, true))
                await release.DownloadAsync(output, timeout.Token, new Progress<TransferCount>(value =>
                    progress.Title = $"Downloading and verifying Crosstalk… {value.Label}"));
            // Preserve Windows' normal internet-download checks, including SmartScreen.
            await File.WriteAllTextAsync(path + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\n", timeout.Token);
            await using var verified = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, true);
            await release.VerifyAsync(verified, timeout.Token);
            timeout.Token.ThrowIfCancellationRequested();
            if (sessionEnded.IsCancellationRequested) return;
            using var installer = Process.Start(new ProcessStartInfo(path)
            {
                UseShellExecute = true, WorkingDirectory = folder.FullName, Verb = "open"
            });
            if (installer == null) throw new InvalidOperationException();
            launched = true;
        }
        catch (Exception error)
        {
            progress.IsOpen = false;
            if (!sessionEnded.IsCancellationRequested &&
                error is not System.ComponentModel.Win32Exception { NativeErrorCode: 1223 } &&
                !(error is OperationCanceledException && timeout.IsCancellationRequested))
            {
                if (!AppWindow.IsVisible) Desktop.Show();
                await Ask("Couldn't update Crosstalk",
                    "Nothing was installed by the app. Check your connection and free space, then try again from This device. " +
                    "If it still fails, check the latest release on the Crosstalk GitHub page.");
            }
        }
        finally
        {
            updates.Children.Remove(progress);
            updating = false;
            if (!launched && path != null) RemoveInstaller(path);
        }
        if (launched) Desktop.Quit();
    }

    static void RemoveInstaller(string file)
    {
        try
        {
            var directory = new DirectoryInfo(Path.GetDirectoryName(file)!);
            if (!directory.Exists || directory.Attributes.HasFlag(FileAttributes.ReparsePoint) ||
                !Guid.TryParseExact(directory.Name, "N", out _)) return;
            File.Delete(file);
            directory.Delete(false);
        }
        catch (Exception) { /* Still running or locked by Windows. Retry next launch. */ }
    }

    internal static void DiscardInstallers()
    {
        try
        {
            var root = new DirectoryInfo(Staging);
            if (!root.Exists || root.Attributes.HasFlag(FileAttributes.ReparsePoint)) return;
            foreach (var folder in root.EnumerateDirectories())
                foreach (var arch in new[] { "x64", "arm64" })
                    RemoveInstaller(Path.Combine(folder.FullName, $"Crosstalk-windows-{arch}-setup.exe"));
        }
        catch (Exception) { /* An unavailable staging folder must not block startup. */ }
    }
}
