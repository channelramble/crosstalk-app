using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Windows.Security.Cryptography;
using Windows.Security.Cryptography.DataProtection;

namespace Crosstalk;

internal sealed partial class Shell
{
    readonly InfoBar reconnect;
    readonly TextBlock opening = new() { HorizontalAlignment = HorizontalAlignment.Center,
        VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 86, 0, 0), Visibility = Visibility.Collapsed };
    readonly DispatcherTimer away = new() { Interval = TimeSpan.FromSeconds(2) };
    readonly Dictionary<string, string> computerNames = new();
    ScrollViewer? recovery;
    int retrySeconds = 2;
    bool legacyPage;
    Session? pairingAttempt;
    string? failureReason;
    static string HostLabel(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)) return "your computer";
        if (uri.HostNameType != UriHostNameType.Dns || uri.IsLoopback) return "your computer";
        return uri.IdnHost.Split('.')[0];
    }

    string Computer(Machine source)
    {
        if (computerNames.TryGetValue(source.Url, out var saved)) return saved;
        var label = HostLabel(source.Url);
        if (label != "your computer" || source.Home) return label;
        int index = session == null ? -1 : Array.FindIndex(session.Machines, m => m.Url == source.Url);
        return index < 0 ? "another computer" : $"Computer {index + 1}";
    }

    Button DesktopMenu()
    {
        var menu = new MenuFlyout();
        void Add(string label, Action run)
        {
            var entry = new MenuFlyoutItem { Text = label };
            entry.Click += (_, _) => run();
            menu.Items.Add(entry);
        }
        if (ready && webOnly)
        {
            Add("New chat", () => Act("chat.new"));
            Add("Search chats", () => Act("focus.search"));
            Add("Refresh chats", () => Act("chats.refresh"));
        }
        Add("New window", () => Desktop.Open());
        Add("Windows preferences", () => _ = PreferencesDialog());
        Add("Unsent replies and drafts", () => _ = ReviewFailedReplies());
        Add("Quit", Desktop.Leave);
        var button = new Button { Content = Glyph("more"), Flyout = menu, Background = null, BorderThickness = new Thickness(0) };
        Label(button, "Crosstalk menu");
        return button;
    }

    readonly ProgressRing loading;
    static readonly SemaphoreSlim snapshotLock = new(1, 1);
    readonly DispatcherTimer retryTimer = new() { Interval = TimeSpan.FromSeconds(5) };
    readonly DispatcherTimer saveTimer = new() { Interval = TimeSpan.FromMilliseconds(450) };
    readonly DispatcherTimer watchdog = new() { Interval = TimeSpan.FromSeconds(8) };
    string activeMachine = "";
    string? activeRoom;
    bool disconnected;
    bool initializingView, waitingForPage, showingStartup;
    Destination? initialRoute;
    bool restoreChat = true;
    bool isDesktop => !demo && !capture;
    string CacheFile => Path.Combine(Diagnostics.Folder, "recent.bin");

    void SetupRecovery()
    {
        var retry = new Button { Content = "Try again" };
        retry.Click += async (_, _) => await Retry();
        reconnect.ActionButton = retry;
        reconnect.VerticalAlignment = VerticalAlignment.Top;
        AutomationProperties.SetLiveSetting(reconnect, Microsoft.UI.Xaml.Automation.Peers.AutomationLiveSetting.Assertive);
        AutomationProperties.SetName(loading, "Opening chats");
        Place(root, loading, 1);
        Place(root, opening, 1);
        loading.Visibility = Visibility.Collapsed;
        away.Tick += (_, _) =>
        {
            away.Stop();
            if (!disconnected || !ready) return;
            reconnect.IsOpen = true;
            DimOfflineRows();
        };
        retryTimer.Tick += async (_, _) => await Retry();
        watchdog.Tick += async (_, _) =>
        {
            if (!watchdog.IsEnabled) return;
            watchdog.Stop();
            var view = browser;
            if (ready || view == null) return;
            if (failureReason != null) { NavigationFailed(failureReason); return; }
            try
            {
                async Task<string> ContentPresent(CoreWebView2 engine) =>
                    await engine.ExecuteScriptAsync("Boolean(document.body?.innerText.trim() || document.querySelector('input,canvas,button'))");
                if (!initializingView && view.CoreWebView2 is { } core && origin != null && Hubs.OnApplication(origin, core.Source) &&
                    await ContentPresent(core).WaitAsync(TimeSpan.FromSeconds(1)) == "true")
                {
                    if (view == browser && !ready)
                    {
                        legacyPage = true;
                        LoadedPage();
                        DeliverPending();
                    }
                    return;
                }
            }
            catch { /* A stalled renderer needs recovery too. */ }
            if (view != browser || ready) return;
            if (!waitingForPage && (pairingAttempt ?? session) is { } saved)
            {
                // Give the same profile, navigation and renderer a full minute.
                // Only the explicit Try again button starts over before then.
                waitingForPage = true;
                ShowRecovery(saved, "Still opening… You can wait.", startup: true);
                watchdog.Interval = TimeSpan.FromSeconds(52);
                watchdog.Start();
                return;
            }
            NavigationFailed(initializingView ? "Windows couldn't open the conversation view. Crosstalk will try again."
                : "The page took over a minute to open. Crosstalk will try again.");
        };
        saveTimer.Tick += async (_, _) =>
        {
            saveTimer.Stop();
            if (chats != null && ChatSnapshot.CanCache(chats) && session != null && search.Text.Length == 0)
                await SaveSnapshot(ChatSnapshot.From(chats, session) with { ComputerNames = new(computerNames) });
        };
    }

    void LoadedPage()
    {
        watchdog.Stop();
        waitingForPage = false;
        watchdog.Interval = TimeSpan.FromSeconds(8);
        retryTimer.Stop();
        retrySeconds = 2;
        HideRecovery();
        loading.Visibility = opening.Visibility = Visibility.Collapsed;
    }

    void HideRecovery()
    {
        if (recovery != null) root.Children.Remove(recovery);
        recovery = null;
    }

    internal void Wake()
    {
        if (started && (recovery != null || reconnect.IsOpen)) _ = Retry();
    }

    async Task SaveSnapshot(ChatSnapshot? data)
    {
        if (!isDesktop || (data != null && !Desktop.Primary(this))) return;
        await snapshotLock.WaitAsync();
        try
        {
            if (data == null) { File.Delete(CacheFile); return; }
            var bytes = CryptographicBuffer.CreateFromByteArray(JsonSerializer.SerializeToUtf8Bytes(data, Bridge.Json));
            var encrypted = await new DataProtectionProvider("LOCAL=user").ProtectAsync(bytes);
            CryptographicBuffer.CopyToByteArray(encrypted, out var file);
            Directory.CreateDirectory(Diagnostics.Folder);
            await File.WriteAllBytesAsync(CacheFile, file);
        }
        catch (Exception) { /* Session restore does not depend on this optional cache. */ }
        finally { snapshotLock.Release(); }
    }

    async Task<ChatSnapshot?> LoadSnapshot(Session saved)
    {
        if (!isDesktop || !Desktop.Primary(this) || !File.Exists(CacheFile)) return null;
        try
        {
            if (new FileInfo(CacheFile).Length > 512 * 1024) return null;
            var bytes = CryptographicBuffer.CreateFromByteArray(await File.ReadAllBytesAsync(CacheFile));
            var clear = await new DataProtectionProvider().UnprotectAsync(bytes);
            CryptographicBuffer.CopyToByteArray(clear, out var json);
            var snapshot = JsonSerializer.Deserialize<ChatSnapshot>(json, Bridge.Json);
            return snapshot?.Origin == saved.Machines.Single(m => m.Home).Url ? snapshot : null;
        }
        catch (Exception) { return null; }
    }

    void ReportConnection(ConnectionState state)
    {
        if (session?.Machines.FirstOrDefault(m => m.Key == state.Machine) is not { } machine) return;
        if (!string.IsNullOrWhiteSpace(state.Name) && !state.Name.Contains("://") && !state.Name.Any(char.IsControl))
            computerNames[machine.Url] = state.Name[..Math.Min(96, state.Name.Length)];
        if (!state.Active)
        {
            if (state.Machine == activeMachine) activeRoom = null;
            return;
        }
        if (state.Machine != activeMachine || state.State == "open")
        {
            away.Stop();
            disconnected = reconnect.IsOpen = false;
            DimOfflineRows();
        }
        activeMachine = state.Machine;
        activeRoom = state.Room;
        if (state.State == "open") return;
        reconnect.Title = $"Reconnecting to {Computer(machine)}…";
        if (!disconnected) away.Start();
        disconnected = true;
    }

    void DimOfflineRows()
    {
        var affected = chats?.Sections.SelectMany(s => s.Rows)
            .Where(r => disconnected && r.Machine == activeMachine).Select(r => r.Act).ToHashSet();
        foreach (var item in sidebar.MenuItems.OfType<NavigationViewItem>())
            item.Opacity = item.Tag is string act && affected?.Contains(act) == true ? .55 : 1;
    }

    void NavigationFailed(string? reason = null)
    {
        if (capture || demo)
        {
#if CROSSTALK_FIXTURE
            Console.Error.WriteLine($"Windows opening failed. Controller pending={initializingView}, waiting={waitingForPage}, bridge ready={ready}.");
#endif
            Failed();
            return;
        }
        var saved = pairingAttempt ?? session;
        if (saved == null) { Failed(); return; }
        Discard(keepRecovery: true);
        ShowShell(false);
        ShowRecovery(saved, reason);
        retryTimer.Interval = TimeSpan.FromSeconds(retrySeconds);
        retrySeconds = Math.Min(60, retrySeconds * 2);
        retryTimer.Start();
    }

    void ShowRecovery(Session saved, string? reason, bool startup = false)
    {
        if (recovery != null && (showingStartup != startup || reason != null)) HideRecovery();
        if (recovery == null)
        {
            showingStartup = startup;
            var panel = new StackPanel { Spacing = 12, Padding = new Thickness(30), MaxWidth = 540 };
            panel.Children.Add(Text(startup ? "Opening Crosstalk" : "Couldn't open " + Computer(saved.Machines.Single(m => m.Home)), 22, true));
            panel.Children.Add(new TextBlock { Text = reason ?? "Check the address and connection. Crosstalk will keep trying.", TextWrapping = TextWrapping.Wrap });
            var retry = new Button { Content = "Try again" };
            retry.Click += async (_, _) => await Retry(restart: true);
            panel.Children.Add(retry);
            if (session is { } prior)
                foreach (var other in prior.Machines.Where(m => !m.Home))
                {
                    var open = new Button { Content = "Open " + Computer(other) };
                    open.Click += async (_, _) => await SwitchComputer(prior, other);
                    panel.Children.Add(open);
                }
            var pair = new Button { Content = "Pair again" };
            pair.Click += (_, _) => Pair();
            panel.Children.Add(pair);
            var forget = new Button { Content = "Forget this computer" };
            forget.Click += async (_, _) => await Forget(saved);
            panel.Children.Add(forget);
            recovery = new ScrollViewer { Content = panel, Background = new Microsoft.UI.Xaml.Media.SolidColorBrush(
                new Windows.UI.ViewManagement.UISettings().GetColorValue(Windows.UI.ViewManagement.UIColorType.Background)) };
            Place(root, recovery, 1);
            _ = AddCachedNames(saved, panel);
        }
    }

    async Task SwitchComputer(Session saved, Machine target)
    {
        if (!await Ask("Use " + target.Url + " as your main computer?",
            "Its page will have access to all your paired computers. Only switch if you trust it.", "Switch computer")
            || saved != session) return;
        try
        {
            var replacement = new Session(saved.Machines.Select(m => m with { Home = m == target,
                Key = m == target ? "" : m.Url }).ToArray());
            if (!store.Save(new Uri(target.Url), replacement)) throw new InvalidDataException();
            ChangeSession(replacement);
            initialRoute = null;
            await Connect(replacement);
        }
        catch { await Ask("Couldn't switch computers", "Check that you can save data on this PC and try again."); }
    }

    async Task Forget(Session? saved)
    {
        if (!await Ask("Sign this device out?",
            "This clears all sign-ins, drafts and settings in this app. Chats stay on their machines. Pair again to come back.",
            "Clear saved data")) return;
        if (saved == null ? profileRead : (pairingAttempt ?? session) != saved) return;
        try { store.Clear(); }
        catch
        {
            await Ask("Couldn't clear this PC", "Windows couldn't remove the saved sign-in. Check access to your Windows account and try again.");
            return;
        }
        profileRead = false;
        string? warning = null;
        try
        {
            Discard();
            ChangeSession(null, explicitForget: true);
            computerNames.Clear();
            await SaveSnapshot(null);
            var blank = new WebView2();
            browserSlot.Children.Add(blank);
            try
            {
                var env = await CoreWebView2Environment.CreateWithOptionsAsync(null, Path.Combine(Diagnostics.Folder, "WebView"), null);
                await blank.EnsureCoreWebView2Async(env, env.CreateCoreWebView2ControllerOptions());
                await blank.CoreWebView2.Profile.ClearBrowsingDataAsync();
            }
            finally { blank.Close(); }
        }
        catch { warning = "Couldn't finish clearing this PC. Pairing will clear the web data before continuing."; }
        profileRead = true;
        pendingPair = null;
        Pair(warning);
    }

    async Task AddCachedNames(Session saved, StackPanel panel)
    {
        var recent = await LoadSnapshot(saved);
        if (recent == null || session != saved) return;
        foreach (string name in recent.Names)
            panel.Children.Add(Text(name, 14, false, .6));
    }

    async Task Retry(bool restart = false)
    {
        retryTimer.Stop();
        if (ready) { Send(new { t = "act", act = "connection.retry" }); return; }
        var candidate = pairingAttempt ?? session;
        if (candidate == null || (browser != null && !restart) || recovery == null) return;
        try { await Connect(candidate, newPairing: pairingAttempt != null, retry: true); }
        catch { NavigationFailed(); }
    }

    void Delivered(Chats list)
    {
        if (session == null) return;
        if (disconnected) DimOfflineRows();
        if (isDesktop)
        {
            saveTimer.Stop();
            if (ChatSnapshot.CanCache(list)) saveTimer.Start();
        }
    }

    void DeliverPending()
    {
        if ((!ready && !legacyPage) || session == null) return;
        if (initialRoute != null)
        {
            var destination = initialRoute;
            initialRoute = null;
            Go(destination);
        }
        if (legacyPage)
        {
            if (pendingFiles != null) FromExplorer(pendingFiles);
            return;
        }
        if (isDesktop && Desktop.Primary(this))
        {
            foreach (var draft in replyStore.Waiting)
            {
                if (draft.Resolve(session) == null) continue;
                RequestDraft(draft);
            }
        }
        if (pendingFiles != null && isDesktop) FromExplorer(pendingFiles);
    }

    internal async void NotifyFailure(string message, Machine? source = null, string? room = null, string? text = null)
    {
        object contents = message;
        if (!string.IsNullOrEmpty(text))
        {
            string explanation;
            SavedReply? backup = null;
            try
            {
                backup = replyStore.Keep(source, room, text);
                explanation = "Your reply wasn't sent. A backup stays under Unsent replies and drafts in the Crosstalk menu until the chat confirms the draft or you remove it.";
            }
            catch { explanation = "Your reply wasn't sent and Windows couldn't save a copy. Copy it before closing this message."; }
            if (source != null && Destination.Id(room) && !legacyPage)
            {
                replyStore.Queue(backup ?? new SavedReply(Guid.NewGuid().ToString("N"), SavedReply.Key(source), room, text));
                DeliverPending();
                explanation += " It will go into the original chat’s draft when the page is ready.";
            }
            else explanation += " Open the original chat and paste this text there.";
            contents = ReplyCopy(explanation, text);
        }
        if (root.XamlRoot == null)
        {
            RoutedEventHandler? handler = null;
            handler = async (_, _) => { root.Loaded -= handler; await Ask("Crosstalk", contents); };
            root.Loaded += handler;
        }
        else await Ask("Crosstalk", contents);
    }

    public void Go(Destination destination)
    {
        if (legacyPage)
        {
            if (origin != null && browser?.CoreWebView2 is { } core && Hubs.OnApplication(origin, core.Source)
                && destination.LegacyAddress(session) is { } url) core.Navigate(url.AbsoluteUri);
            else NotifyFailure("Open this chat on its own computer. Update Crosstalk there to follow links between computers.");
            return;
        }
        if (!ready) { initialRoute = destination; return; }
        if (destination.Available(session)) Send(new { t = "go", url = destination.Url, machine = destination.Machine });
    }
}
