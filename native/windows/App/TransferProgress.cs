using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Crosstalk;

internal sealed partial class Shell
{
    // Each simultaneous transfer owns its own button and cancellation source.
    readonly StackPanel transfers = new() { VerticalAlignment = VerticalAlignment.Bottom, Spacing = 4 };
    sealed class ProgressLine : IDisposable
    {
        readonly StackPanel parent;
        readonly CancellationTokenSource cancel;
        readonly InfoBar bar;
        readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromSeconds(1) };
        public CancellationToken Token => cancel.Token;
        public IProgress<TransferCount> Reporter { get; }
        bool closed;

        public ProgressLine(StackPanel parent, string title, CancellationToken session)
        {
            this.parent = parent;
            cancel = CancellationTokenSource.CreateLinkedTokenSource(session);
            var stop = new Button { Content = "Cancel" };
            stop.Click += (_, _) => { stop.IsEnabled = false; cancel.Cancel(); };
            bar = new InfoBar { IsClosable = false, IsOpen = true, Title = title, ActionButton = stop };
            Reporter = new Progress<TransferCount>(value => { if (!closed) bar.Message = value.Label; });
            timer.Tick += (_, _) =>
            {
                timer.Stop();
                if (!closed && !cancel.IsCancellationRequested) parent.Children.Add(bar);
            };
            timer.Start();
        }

        public void Dispose()
        {
            closed = true;
            timer.Stop();
            parent.Children.Remove(bar);
            cancel.Dispose();
        }
    }

    static string SharedFiles => Path.Combine(Diagnostics.Folder, "Shared");
    internal static void DiscardShares()
    {
        try
        {
            var root = new DirectoryInfo(SharedFiles);
            if (!root.Exists || root.Attributes.HasFlag(FileAttributes.ReparsePoint)) return;
            foreach (var folder in root.EnumerateDirectories())
            {
                if (folder.Attributes.HasFlag(FileAttributes.ReparsePoint) || !Guid.TryParseExact(folder.Name, "N", out _)) continue;
                foreach (var file in folder.EnumerateFiles()) file.Delete();
                folder.Delete(false);
            }
        }
        catch { /* A recipient can keep a file open. Retry at next launch. */ }
    }

    static async Task Download(Transfer job, string destination, ProgressLine line)
    {
        string stage = Path.Combine(Path.GetDirectoryName(destination)!, $".crosstalk-{Guid.NewGuid():N}.part");
        try
        {
            await using (var output = new FileStream(stage, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, true))
            {
                await job.CopyToAsync(output, line.Token, progress: line.Reporter);
                await output.FlushAsync(line.Token);
            }
            // Keep provenance through the final same-directory rename. Never
            // commit an unmarked file after a failed download or cancelled save.
            try { await File.WriteAllTextAsync(stage + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\n", line.Token); }
            catch (Exception e) when (e is IOException or NotSupportedException or UnauthorizedAccessException)
            {
                throw new NotSupportedException("This location cannot keep Windows download protection.", e);
            }
            line.Token.ThrowIfCancellationRequested();
            File.Move(stage, destination, true);
        }
        finally { try { File.Delete(stage); } catch { } }
    }
}
