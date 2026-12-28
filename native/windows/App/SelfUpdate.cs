using System.Diagnostics;
using Microsoft.UI.Dispatching;

namespace Crosstalk;

/// Puts a newer Crosstalk in place of this one. WindowsUpdate fetches its setup program and checks it against Crosstalk's
/// own key. Here that program runs without questions while nobody uses the app, and opens the new version with the same
/// chat. It keeps the version before until the new one has started, and brings it back if that doesn't (Setup.iss).
internal static class SelfUpdate
{
    enum Step { None, Getting, Ready, Installing, Failed }
    sealed class Problem(string words) : Exception(words);

    static readonly string Folder = Path.Combine(Diagnostics.Folder, "Installers");
    /// Setup waits for this file: the new version is up.
    static string Started => Path.Combine(Folder, "started");

    static Step step;
    static string? tag, version, why, setup, noticed;
    static int? percent;
    static bool wanted;
    /// This is the version before one that didn't start.
    static bool back;
    static WindowsUpdate? release;
    static DispatcherQueueTimer? quiet;

    /// How it stands, as the page hears it.
    internal static object Message
    {
        get
        {
            var words = new Dictionary<string, object>
            {
                ["t"] = "update", ["step"] = step.ToString().ToLowerInvariant(), ["auto"] = Preferences.Current.Updates
            };
            if (version != null) words["version"] = version;
            if (step == Step.Getting && percent is { } done) words["percent"] = done;
            if (step == Step.Failed && why != null) words["why"] = why;
            return words;
        }
    }

    static void Say(Step now, string? reason = null)
    {
        step = now;
        why = reason;
        if (now != Step.Getting) percent = null;
        Desktop.TellUpdate();
    }

    /// Goes on by itself. What goes wrong in it is shown on the page, and anything else is written down.
    internal static async void Start(Task work)
    {
        try { await work; }
        catch (Exception error) { Diagnostics.Failure(error); }
    }

    // Getting it

    /// A release has a newer app. `now`: the person asked for it, so it goes in as soon as it's here.
    internal static async Task Offered(string found, bool now)
    {
        if (!WindowsUpdate.ValidTag(found)) return;
        noticed = found;
        wanted |= now;
        if (step is Step.Getting or Step.Installing) return;
        if (step == Step.Ready && tag == found)
        {
            if (now) await Install(asked: true);
            return;
        }
        // One that didn't start isn't fetched again and again by itself.
        if (!now && (!Preferences.Current.Updates || Preferences.Current.UpdateFailed == found)) return;
        tag = found;
        version = null;
        Say(Step.Getting);
        try
        {
            Replaceable();
            using var checking = new CancellationTokenSource(TimeSpan.FromSeconds(45));
            release = await WindowsUpdate.CheckAsync(found, Shell.Installed, checking.Token);
            version = release.Version;
            Say(Step.Getting);
            setup = await Fetch(release);
        }
        catch (Exception error)
        {
            wanted = false;
            Say(Step.Failed, error is Problem ? error.Message
                : "Couldn't get a verified update. Check your connection and free space, then try again.");
            return;
        }
        Say(Step.Ready);
        if (wanted) await Install(asked: true);
        else Wait();
    }

    static async Task<string> Fetch(WindowsUpdate release)
    {
        Discard(keep: release.Version);
        var folder = Directory.CreateDirectory(Path.Combine(Folder, release.Version));
        var path = Path.Combine(folder.FullName, release.Name);
        // Already here from before Windows was shut down?
        if (File.Exists(path))
            try
            {
                await using var had = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, true);
                await release.VerifyAsync(had, CancellationToken.None);
                return path;
            }
            catch (Exception error) when (error is InvalidDataException or IOException) { File.Delete(path); }
        await using var output = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 81920, true);
        await release.DownloadAsync(output, CancellationToken.None, new Progress<TransferCount>(count =>
        {
            if (step != Step.Getting || count.Total is not > 0) return;
            int done = (int)Math.Min(99, count.Bytes * 100 / count.Total.Value);
            if (done == percent) return;
            percent = done;
            Desktop.TellUpdate();
        }));
        return path;
    }

    /// Only the copy that Setup put on this PC can be replaced by it.
    static void Replaceable()
    {
        if (!File.Exists(Path.Combine(AppContext.BaseDirectory, "unins000.exe")))
            throw new Problem("This copy of Crosstalk wasn't installed with its setup program, so it can't update itself. " +
                "Get the setup program in a browser: Settings → This device → Get the app.");
    }

    // Putting it in

    /// The person switched updating by itself on or off.
    internal static async Task Automatic(bool on)
    {
        Preferences.Save(Preferences.Current with { Updates = on });
        Desktop.TellUpdate();
        if (!on) return;
        if (step == Step.Ready) Wait();
        else if (step == Step.None && noticed is { } found) await Offered(found, now: false);
    }

    /// Looks every minute whether anyone would notice.
    static void Wait()
    {
        if (quiet == null)
        {
            quiet = DispatcherQueue.GetForCurrentThread().CreateTimer();
            quiet.Interval = TimeSpan.FromMinutes(1);
            quiet.Tick += async (_, _) =>
            {
                if (step != Step.Ready || !Preferences.Current.Updates) quiet.Stop();
                else if (Desktop.OutOfUse() && !await Desktop.Busy()) await Install(asked: false);
            };
        }
        quiet.Start();
    }

    /// Starts Setup without questions. It closes this app when it's ready to replace it, and opens the new version the way
    /// this one stood. `leaving`: the person quits, so nothing stays open afterwards.
    internal static async Task Install(bool asked, bool leaving = false)
    {
        if (step != Step.Ready || release == null || setup == null) return;
        Say(Step.Installing);
        Process? running;
        try
        {
            Replaceable();
            // Nothing may change the file between this check and its start.
            await using var verified = new FileStream(setup, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, true);
            await release.VerifyAsync(verified, CancellationToken.None);
            Preferences.Save(Preferences.Current with { UpdateTried = release.Version + " " + tag });
            running = Process.Start(new ProcessStartInfo(setup)
            {
                UseShellExecute = false, WorkingDirectory = Folder,
                // Someone who asked sees how far it is. In a quiet moment nothing shows.
                ArgumentList = { "/SP-", asked ? "/SILENT" : "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NOCANCEL", "/NORESTART",
                    "/UPDATE=" + (leaving ? "none" : Desktop.Standing()) }
            });
            if (running == null) throw new InvalidOperationException();
        }
        catch (Exception error)
        {
            Undone(error is Problem ? error.Message : "Windows didn't start the setup program. Try again, or restart this PC first.");
            return;
        }
        if (leaving) return;
        // Setup ends this app. If it ends itself first, it couldn't do its work.
        using (running) await running.WaitForExitAsync();
        await Task.Delay(TimeSpan.FromSeconds(2));
        if (step == Step.Installing) Undone("The setup program stopped before it changed anything. Try again, or restart this PC first.");
    }

    static void Undone(string reason)
    {
        wanted = false;
        try { Preferences.Save(Preferences.Current with { UpdateTried = null, UpdateFailed = tag }); } catch { }
        Say(Step.Failed, reason);
    }

    /// The person quits while a newer version waits: it goes in now, and is what opens next time.
    internal static Task Leaving() => Preferences.Current.Updates ? Install(asked: false, leaving: true) : Task.CompletedTask;

    // After it

    /// The app is up. An update that was tried and isn't this version didn't start: it's said once, and isn't tried again by itself.
    internal static void Launched(DispatcherQueue queue)
    {
        if (Preferences.Current.UpdateTried?.Split(' ') is [var was, .. var rest] && was != Shell.Installed)
        {
            back = true;
            version = was;
            step = Step.Failed;
            why = "It didn't start on this PC, so the version before it is back.";
            try { Preferences.Save(Preferences.Current with { UpdateTried = null, UpdateFailed = rest.FirstOrDefault() ?? was }); } catch { }
        }
        var up = queue.CreateTimer();
        up.Interval = TimeSpan.FromSeconds(3);
        up.IsRepeating = false;
        up.Tick += (_, _) => Up();
        up.Start();
    }

    static void Up()
    {
        try
        {
            if (!back && (Preferences.Current.UpdateTried != null || Environment.GetCommandLineArgs() is [_, "--updated", _]))
            {
                Directory.CreateDirectory(Folder);
                File.WriteAllText(Started, Shell.Installed);
                Preferences.Save(Preferences.Current with { UpdateTried = null, UpdateFailed = null });
            }
        }
        catch (Exception error) { Diagnostics.Failure(error); }
        Desktop.EndTrial();
        // One that waited for a quiet moment when Windows was shut down stays for the next look.
        if (step is Step.None or Step.Failed) Discard(newer: true);
    }

    /// Takes away setup programs that aren't needed any more: all of them, all but one, or all that aren't newer than this app.
    internal static void Discard(string? keep = null, bool newer = false)
    {
        try
        {
            var root = new DirectoryInfo(Folder);
            if (!root.Exists || root.Attributes.HasFlag(FileAttributes.ReparsePoint)) return;
            foreach (var folder in root.EnumerateDirectories())
            {
                bool ours = Version.TryParse(folder.Name, out var version) || Guid.TryParseExact(folder.Name, "N", out _);
                if (!ours || folder.Name == keep || folder.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;
                if (newer && version != null && version > Version.Parse(Shell.Installed)) continue;
                try
                {
                    foreach (var arch in new[] { "x64", "arm64" })
                        File.Delete(Path.Combine(folder.FullName, $"Crosstalk-windows-{arch}-setup.exe"));
                    folder.Delete(false);
                }
                catch (Exception) { /* Still running, or held by Windows. The next start tries again. */ }
            }
        }
        catch (Exception) { /* A folder that can't be read must not keep the app from starting. */ }
    }
}
