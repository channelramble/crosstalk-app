using Microsoft.UI.Dispatching;
using Microsoft.Windows.AppNotifications;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.Windows.AppLifecycle;
using Windows.Graphics;
using Windows.ApplicationModel.Activation;
using WinRT.Interop;

namespace Crosstalk;

// One registered process owns all windows, the tray and one listener per machine.
internal static class Desktop
{
    static readonly List<Shell> windows = [];
    static AppInstance? owner;
    static DispatcherQueue? dispatcher;
    static Tray? tray;
    static bool quitting;
    static Session? current;
    internal static bool Primary(Shell shell) => windows.FirstOrDefault() == shell;
    internal static bool HasSession => current != null;
    internal static Session? SavedSession => current;
    internal static int PairingGeneration { get; private set; }

    public static async Task Launch()
    {
        dispatcher = DispatcherQueue.GetForCurrentThread();
        owner = AppInstance.FindOrRegisterForKey("Crosstalk.Desktop.v1");
        // Register before reading cold-launch toast arguments. Secondary
        // instances only redirect ordinary launches to this process.
        if (owner.IsCurrent) Notifications.Register(dispatcher);
        var args = AppInstance.GetCurrent().GetActivatedEventArgs();
        if (!owner.IsCurrent)
        {
            // Pass the permission from this user-initiated launch to the owner
            // before it tries to restore a window from the tray.
            AllowSetForegroundWindow(owner.ProcessId);
            await owner.RedirectActivationToAsync(args);
            Application.Current.Exit();
            return;
        }
        Installer.Listen(dispatcher);
        owner.Activated += (_, e) => dispatcher.TryEnqueue(() => Activate(e));
        Shell.DiscardInstallers();
        Shell.DiscardShares();
        Preferences.Apply();
        try { current = new SessionStore(new CredentialStore(Diagnostics.Folder)).Restore(); }
        catch { /* The visible window presents recovery for unreadable profiles. */ }
        if (current != null && Preferences.Current.Notes) Notifications.Start(current, dispatcher);
        var primary = Open(show: false);
        try { ActivationRegistrationManager.RegisterForProtocolActivation("crosstalk", "", "Crosstalk", ""); }
        catch { /* A managed machine may disallow per-user protocol registration. */ }
        try { tray = new Tray(WindowNative.GetWindowHandle(primary)); }
        catch { tray = null; }
        RefreshOptions();
        NetworkChange.NetworkAddressChanged += NetworkChanged;
        if (args.Kind != ExtendedActivationKind.StartupTask || tray?.Visible != true) Activate(args);
    }

    static void NetworkChanged(object? sender, EventArgs args) => dispatcher?.TryEnqueue(() =>
    {
        if (current != null && Preferences.Current.Notes)
            Notifications.Start(current, dispatcher!, networkChanged: true);
        foreach (var window in windows.ToArray()) window.Wake();
    });

    internal static void Failure(string message, Machine? source = null, string? room = null, string? text = null)
    {
        Show();
        windows.FirstOrDefault()?.NotifyFailure(message, source, room, text);
    }

    // Called only by the per-user uninstaller. Leave saved data to the
    // normal sign-out flow, and remove shell registrations from this app.
    internal static void Unregister()
    {
        try { ActivationRegistrationManager.UnregisterForProtocolActivation("crosstalk", ""); } catch { }
        try { ActivationRegistrationManager.UnregisterForStartupActivation("Crosstalk"); } catch { }
        try { Explorer.SetEnabled(false); } catch { }
        try { Microsoft.Windows.AppNotifications.AppNotificationManager.Default.UnregisterAll(); } catch { }
        Shell.DiscardInstallers();
        Shell.DiscardShares();
    }

    static void Activate(AppActivationArguments args)
    {
        var window = windows.FirstOrDefault();
        if (window == null) return;
        if (args.Data is AppNotificationActivatedEventArgs activationArgs)
        {
            Notifications.Activate(activationArgs);
            return;
        }
        Show();
        if (args.Data is ILaunchActivatedEventArgs launch)
        {
            var command = Explorer.Arguments(launch.Arguments);
            if (command is ["--new-window"]) Open();
            else if (command is ["--bookmarks"]) window.Go(new("", "#/bookmarks"));
            else if (command is ["--share", ..] && Preferences.Current.SendTo) window.FromExplorer(command[1..]);
        }
        if (args.Data is not IProtocolActivatedEventArgs activation) return;
        if (Destination.FromUri(activation.Uri) is { } destination) window.Go(destination);
        else if (Destination.Pairing(activation.Uri) is { } pairing) window.OfferPairing(pairing);
        else window.NotifyFailure("This link is incomplete. Copy the full Crosstalk link and try again.");
    }

    public static Shell Open(Destination? route = null, bool show = true)
    {
        var shell = new Shell(false, false, false);
        windows.Add(shell);
        if (route != null) shell.Go(route);
        if (Primary(shell)) Preferences.Restore(shell.AppWindow);
        try { shell.AppWindow.SetIcon(Path.Combine(AppContext.BaseDirectory, "icon.ico")); } catch { }
        shell.AppWindow.Closing += (_, args) =>
        {
            if (!Primary(shell)) return;
            Preferences.Remember(shell.AppWindow);
            if (quitting || tray?.Visible != true || !HasSession) return;
            args.Cancel = true;
            // Let WinUI unwind the cancelled WM_CLOSE before changing visibility.
            shell.DispatcherQueue.TryEnqueue(() =>
            {
                if (quitting || !windows.Contains(shell) || tray?.Visible != true || !HasSession) return;
                shell.AppWindow.Hide();
                if (!Preferences.Current.TrayExplained && tray.Explain())
                {
                    try { Preferences.Save(Preferences.Current with { TrayExplained = true }); }
                    catch { /* A read-only profile may show the reminder next time. */ }
                }
            });
        };
        shell.Closed += (_, _) =>
        {
            windows.Remove(shell);
            if (windows.Count != 0) return;
            NetworkChange.NetworkAddressChanged -= NetworkChanged;
            Notifications.Stop(exiting: true);
            tray?.Dispose();
            owner?.UnregisterKey();
        };
        if (show) shell.Activate();
        return shell;
    }

    public static void Quit()
    {
        if (quitting) return;
        quitting = true;
        if (windows.FirstOrDefault() is { } main) Preferences.Remember(main.AppWindow);
        foreach (var shell in windows.ToArray().Reverse()) shell.Close();
    }

    [DllImport("user32")] static extern bool AllowSetForegroundWindow(uint processId);
    [DllImport("user32")] static extern bool SetForegroundWindow(nint handle);
    internal static void FocusDrop(Shell window)
    {
        if (quitting || !windows.Contains(window)) return;
        window.Activate();
        SetForegroundWindow(WindowNative.GetWindowHandle(window));
    }

    static bool firstShow = true;
    public static void Show(Destination? target = null)
    {
        if (windows.FirstOrDefault() is not { } shell) return;
        shell.AppWindow.Show();
        shell.Activate();
        if (firstShow && Preferences.Current.Maximized && shell.AppWindow.Presenter is Microsoft.UI.Windowing.OverlappedPresenter size)
            size.Maximize();
        firstShow = false;
        SetForegroundWindow(WindowNative.GetWindowHandle(shell));
        if (target != null) shell.Go(target);
    }

    public static void Update(Shell source, Session? saved)
    {
        if (saved == null || saved.Machines.Length == 0)
        {
            PairingGeneration++;
            current = null;
            Shell.DiscardShares();
            Notifications.ClearHistory();
            tray?.Count(0);
            try { Preferences.Save(new()); } catch { }
            RefreshOptions();
            foreach (var shell in windows.ToArray())
            {
                if (source == shell) continue;
                if (Primary(shell)) shell.ResetToPairing();
                else shell.Close();
            }
            return;
        }
        if (current?.Machines.SequenceEqual(saved.Machines) == true) return;
        current = saved;
        foreach (var shell in windows.ToArray())
            if (shell != source) shell.RefreshSession(saved);
        RefreshOptions();
    }

    static NotePermission lastPermission;
    public static void CheckNotificationPermission()
    {
        if (lastPermission != Notifications.Permission) RefreshNotifications();
    }

    public static void RefreshOptions()
    {
        try { tray?.Hotkey(Preferences.Current.Shortcut); }
        catch { if (windows.FirstOrDefault() is { } shell) shell.ShortcutUnavailable(); }
        RefreshNotifications();
    }

    static void RefreshNotifications()
    {
        lastPermission = Notifications.Permission;
        if (current != null && Preferences.Current.Notes && dispatcher != null)
            Notifications.Start(current, dispatcher);
        else Notifications.Stop();
        foreach (var window in windows.ToArray()) window.RefreshNotificationPreference();
    }

    public static void Badge(int count) => tray?.Count(Math.Max(0, count));
}

internal sealed partial class Shell
{
    internal void RefreshDeviceSettings()
    {
        if (!ready || !isDesktop) return;
        try { Send(new { t = "settings", items = Bridge.DeviceSettings(Notifications.Available, Preferences.Current.Notes, Notifications.Permission) }); }
        catch (Exception error) { Diagnostics.Failure(error); }
    }

    async Task SetNotifications(bool enabled)
    {
        try
        {
            if (enabled != Preferences.Current.Notes)
            {
                Preferences.Save(Preferences.Current with { Notes = enabled });
                Desktop.RefreshOptions();
            }
            if (enabled && !Notifications.Available)
                await Ask("Notifications unavailable", Bridge.NoteHint(Notifications.Permission));
        }
        finally { RefreshDeviceSettings(); }
    }

    internal async void RefreshNotificationPreference()
    {
        // Update live rows immediately. The next document gets the new capability
        // from its bootstrap. Reloading here would destroy pending attachments.
        RefreshDeviceSettings();
        if (browser?.CoreWebView2 is not { } core || session is not { } saved || !ready) return;
        try { await InstallBootstrap(core, saved); }
        catch { await Ask("Settings saved", "Reopen this window to refresh notification settings."); }
    }

    public void ResetToPairing()
    {
        pendingPair = null;
        profileRead = true;
        ChangeSession(null);
        Pair();
    }

    void ChangeSession(Session? saved, bool explicitForget = false)
    {
        if (session?.Machines.SequenceEqual(saved?.Machines ?? []) != true)
        {
            receipts.Clear();
            if (saved?.Machines.Any(m => m.Key == activeMachine &&
                session?.Machines.Any(old => old.Key == m.Key && old.Url == m.Url && old.Token == m.Token) == true) != true)
            {
                activeMachine = "";
                activeRoom = null;
            }
            operations.Cancel();
            operations.Dispose();
            operations = new();
            shareData = null;
            if (saved == null) { ClearReplies(); computerNames.Clear(); pendingFiles = null; }
        }
        session = saved;
        if (isDesktop && (saved != null || Desktop.HasSession || explicitForget)) Desktop.Update(this, saved);
    }

    public async void RefreshSession(Session saved)
    {
        if (profileRead && session?.Machines.SequenceEqual(saved.Machines) == true) return;
        // A peer removed in another window must disappear from this
        // document too. Reopening only on session changes restores drafts.
        await OpenProfile(saved);
    }

    public async void OfferPairing((Uri Hub, string Code) proposal)
    {
        // A protocol activation can arrive before Loaded, or while Retry is
        // on screen. Never interpret an unknown profile as a new installation.
        if (!profileRead || !started || root.XamlRoot == null)
        {
            pendingPair = proposal;
            return;
        }
        // An external URL must not close a running conversation or discard
        // pending attachments just because another app opened a link.
        if ((browser != null || pairingAttempt != null) && !await Ask("Open pairing?",
            $"Go to the pairing form for {proposal.Hub.Authority}? This closes the current page and any unsaved attachments.", "Continue")) return;
        if (started) Pair(link: proposal);
    }

    async Task OfferLocalHub(StackPanel intro, TextBox address)
    {
        if (!isDesktop) return;
        const string local = "http://127.0.0.1:7420";
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            using var response = await Hubs.Client.GetAsync(local + "/api/health", timeout.Token);
            if (!response.IsSuccessStatusCode) return;
            var button = new Button { Content = "Crosstalk on this computer", HorizontalAlignment = HorizontalAlignment.Stretch };
            button.Click += (_, _) => address.Text = local;
            intro.Children.Insert(2, button);
        }
        catch { /* A local hub is optional. */ }
    }

    internal void ShortcutUnavailable() => _ = Ask("Shortcut unavailable", "Another app may use Ctrl+Shift+Space. Release that shortcut and try again.");

    async Task PreferencesDialog()
    {
        if (!isDesktop || !active) return;
        var p = Preferences.Current;
        var notices = new ToggleSwitch { Header = "Show notifications", IsOn = p.Notes };
        var startup = new ToggleSwitch { Header = "Start when I sign in", IsOn = p.Startup };
        var shortcut = new ToggleSwitch { Header = "Open with Ctrl+Shift+Space", IsOn = p.Shortcut };
        var sendTo = new ToggleSwitch { Header = "Show Crosstalk in File Explorer’s Send to menu", IsOn = p.SendTo };
        var panel = new StackPanel { Spacing = 12 };
        panel.Children.Add(notices);
        panel.Children.Add(startup);
        panel.Children.Add(shortcut);
        panel.Children.Add(sendTo);
        panel.Children.Add(new TextBlock { Text = "The tray icon keeps chats connected when the main window closes. Use Quit on its menu to stop Crosstalk.", TextWrapping = TextWrapping.Wrap });
        if (!await Ask("Windows preferences", panel, "Save")) return;
        try
        {
            Preferences.Save(p with { Notes = notices.IsOn, Startup = startup.IsOn, Shortcut = shortcut.IsOn, SendTo = sendTo.IsOn });
            Desktop.RefreshOptions();
            if (notices.IsOn && !Notifications.Available)
                await Ask("Notifications unavailable", Bridge.NoteHint(Notifications.Permission));
        }
        catch { await Ask("Couldn't save Windows preferences", "Check that Windows allows startup apps and the shortcut is free, then try again."); }
    }
}
