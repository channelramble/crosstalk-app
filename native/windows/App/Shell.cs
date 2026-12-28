using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.Web.WebView2.Core;
using System.Text.Json;
using Windows.Graphics;
using Windows.System;
using Microsoft.UI.Composition.SystemBackdrops;
using Stage = Crosstalk.CrashNote.Stage;
using Windows.UI.ViewManagement;

namespace Crosstalk;

internal sealed partial class Shell : Window
{
    readonly bool demo, dark, capture;
#if CROSSTALK_FIXTURE
    readonly MemoryOnly secrets = new();
    readonly SessionStore store;
#else
    readonly SessionStore store = new(new CredentialStore(Diagnostics.Folder));
#endif
    readonly Grid root;
    readonly TitleBar title;
    readonly AutoSuggestBox search;
    readonly NavigationView sidebar;
    readonly Grid body;
    readonly Grid header;
    readonly StackPanel tabs;
    readonly Grid browserSlot;
    WebView2? browser;
    Uri? origin;
    Session? session;
    bool profileRead;
    (Uri Hub, string Code)? pendingPair;
    Chrome? chrome;
    Chats? chats;
    string? bootstrap;
    bool started, ready, webOnly, updatingSearch, active, compact, shellVisible;
    ElementTheme platformTheme = ElementTheme.Default;
    readonly CoreWebView2PreferredColorScheme demoScheme;
    static readonly Lazy<string> Legacy = new(() =>
    {
        using var resource = typeof(Shell).Assembly.GetManifestResourceStream("Crosstalk.legacy.js");
        using var reader = new StreamReader(resource!);
        return reader.ReadToEnd();
    });

    static void Place(Grid grid, FrameworkElement control, int row = 0, int column = 0)
    {
        Grid.SetRow(control, row);
        Grid.SetColumn(control, column);
        grid.Children.Add(control);
    }
    static RowDefinition AutoRow() => new() { Height = GridLength.Auto };
    static RowDefinition StretchRow() => new() { Height = new GridLength(1, GridUnitType.Star) };
    static ColumnDefinition AutoColumn() => new() { Width = GridLength.Auto };
    static ColumnDefinition StretchColumn() => new() { Width = new GridLength(1, GridUnitType.Star) };

    public Shell(bool demo, bool dark, bool capture)
    {
#if CROSSTALK_FIXTURE
        store = new(secrets);
#endif
        Diagnostics.At(Stage.Controls);
        reconnect = new() { Severity = InfoBarSeverity.Warning, IsClosable = false };
        loading = new() { Width = 32, Height = 32, IsActive = true, IsHitTestVisible = false };
        root = new() { FlowDirection = System.Globalization.CultureInfo.CurrentUICulture.TextInfo.IsRightToLeft
            ? FlowDirection.RightToLeft : FlowDirection.LeftToRight };
        title = new() { Title = "Crosstalk", IsPaneToggleButtonVisible = true };
        search = new() { Width = 320, QueryIcon = Glyph("search") };
        sidebar = new()
        {
            IsBackButtonVisible = NavigationViewBackButtonVisible.Collapsed,
            IsSettingsVisible = false, IsPaneToggleButtonVisible = false, IsTitleBarAutoPaddingEnabled = false,
            OpenPaneLength = PaneWidth, PaneDisplayMode = NavigationViewPaneDisplayMode.Left,
        };
        AutomationProperties.SetAutomationId(sidebar, "ChatList");
        AutomationProperties.SetName(sidebar, "Chats and navigation");
        body = new();
        header = new() { Padding = new Thickness(16, 8, 10, 8) };
        tabs = new() { Orientation = Orientation.Horizontal, Spacing = 6 };
        browserSlot = new();
        this.demo = demo;
        this.dark = dark;
        this.capture = capture;
        demoScheme = dark ? CoreWebView2PreferredColorScheme.Dark : CoreWebView2PreferredColorScheme.Light;
        Title = "Crosstalk";
        Diagnostics.At(Stage.Backdrop);
        if (!capture && MicaController.IsSupported()) SystemBackdrop = new MicaBackdrop();
        if (demo) { root.RequestedTheme = dark ? ElementTheme.Dark : ElementTheme.Light; root.Background = Brush(dark ? "#202020" : "#F3F4F6"); }
        if (capture) AppWindow.Resize(new SizeInt32(1280, 910));
        Diagnostics.At(Stage.Title);
        ExtendsContentIntoTitleBar = true;
        root.RowDefinitions.Add(AutoRow());
        root.RowDefinitions.Add(StretchRow());
        title.IconSource = new FontIconSource { Glyph = "\uE8BD" };
        title.Content = search;
        AutomationProperties.SetAutomationId(search, "ChatSearch");
        search.TextChanged += (_, args) =>
        {
            if (updatingSearch || args.Reason != AutoSuggestionBoxTextChangeReason.UserInput) return;
            if ((chrome?.Search ?? chats?.Search) is { } query) Act(query.Act, search.Text);
        };
        search.QuerySubmitted += (_, _) => SearchResult(open: true);
        search.PreviewKeyDown += (_, args) =>
        {
            if (args.Key == VirtualKey.Down && SearchResult(open: false)) args.Handled = true;
        };
        title.BackRequested += (_, _) => Back();
        header.ColumnDefinitions.Add(AutoColumn());
        header.ColumnDefinitions.Add(StretchColumn());
        header.ColumnDefinitions.Add(AutoColumn());
        body.RowDefinitions.Add(AutoRow());
        body.RowDefinitions.Add(AutoRow());
        body.RowDefinitions.Add(AutoRow());
        body.RowDefinitions.Add(StretchRow());
        Place(body, header);
        Place(body, tabs, 1);
        var notices = new StackPanel();
        notices.Children.Add(reconnect);
        notices.Children.Add(transfers);
        var bars = new ScrollViewer { Content = notices, HorizontalContentAlignment = HorizontalAlignment.Stretch };
        body.SizeChanged += (_, _) => bars.MaxHeight = body.ActualHeight * .5;
        Place(body, bars, 2);
        Place(body, browserSlot, 3);
        root.SizeChanged += (_, _) =>
        {
            paneHost.Width = Math.Min(PaneWidth, root.ActualWidth);
            if ((root.ActualWidth < 860) != compact)
            {
                compact = root.ActualWidth < 860;
                LayoutPane(!compact && widePaneOpen);
            }
            search.Width = Math.Clamp(root.ActualWidth * 0.29, 120, 430);
            State();
        };
        Activated += (_, args) =>
        {
            active = args.WindowActivationState != WindowActivationState.Deactivated;
            left = Environment.TickCount64;
            if (active)
            {
                Wake();
                if (isDesktop) Desktop.CheckNotificationPermission();
            }
            State();
        };
        root.ActualThemeChanged += (_, _) => { if (root.RequestedTheme == ElementTheme.Default && ready) Send(Appearance()); };
        var settings = new UISettings();
        // (AccessibilitySettings says so only to apps with a CoreWindow: subscribing in a desktop app throws "Element not found".)
        var contrast = Microsoft.UI.System.ThemeSettings.CreateForWindowId(AppWindow.Id);
        void Changed() => DispatcherQueue.TryEnqueue(() => { if (ready) Send(Appearance()); });
        void SystemColors(UISettings sender, object args) => Changed();
        void Contrast(Microsoft.UI.System.ThemeSettings sender, object args) => Changed();
        settings.TextScaleFactorChanged += SystemColors;
        settings.ColorValuesChanged += SystemColors;
        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041)) settings.AnimationsEnabledChanged += SystemColors;
        settings.AdvancedEffectsEnabledChanged += SystemColors;
        contrast.Changed += Contrast;
        Closed += (_, _) =>
        {
            Diagnostics.At(Stage.Closing);
            // The NavigationView is already tearing down here. Don't mutate its collections.
            ready = false;
            started = false;
            settings.TextScaleFactorChanged -= SystemColors;
            settings.ColorValuesChanged -= SystemColors;
            if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041)) settings.AnimationsEnabledChanged -= SystemColors;
            settings.AdvancedEffectsEnabledChanged -= SystemColors;
            contrast.Changed -= Contrast;
            retryTimer.Stop();
            away.Stop();
            watchdog.Stop();
            saveTimer.Stop();
            operations.Cancel();
            if (sharing != null) sharing.DataRequested -= OnShare;
            browser?.Close();
            browser = null;
        };
        root.Loaded += (_, _) =>
        {
            if (started) return;
            started = true;
            Diagnostics.At(Stage.Loaded);
            // Let WinUI finish loading and measuring the title bar and navigation pane first.
            DispatcherQueue.TryEnqueue(async () =>
            {
#if CROSSTALK_FIXTURE
                if (demo) await Connect(null); else await RunFixture();
#else
                await OpenSaved();
#endif
            });
        };
        Place(root, title);
        SetupNavigation();
        SetupModalLayer();
        SetupRecovery();
        if (isDesktop) ConfigureDrop(sidebar);
        Content = root;
        SetTitleBar(title);
        ShowShell(false);
    }

    void InvokeRow(string act)
    {
        if (chrome?.Screen.Modal == true) return;
        if (compact) SetPaneOpen(false);
        Act(act);
    }

    void ShowShell(bool show)
    {
        if (shellVisible != show)
        {
            shellVisible = show;
            LayoutPane(!compact && widePaneOpen);
        }
        title.IsPaneToggleButtonVisible = show;
        search.Visibility = show && (chrome?.Search ?? chats?.Search) != null ? Visibility.Visible : Visibility.Collapsed;
        header.Visibility = show && chrome != null ? Visibility.Visible : Visibility.Collapsed;
        tabs.Visibility = show && tabs.Children.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
        if (!show)
        {
            title.IsBackButtonVisible = false;
            title.RightHeader = isDesktop ? DesktopMenu() : null;
        }
    }

    static bool HasWebView()
    {
        try { return !string.IsNullOrEmpty(CoreWebView2Environment.GetAvailableBrowserVersionString(null)); }
        catch { return false; }
    }

    void Pair(string? message = null, (Uri Hub, string Code)? link = null, bool ended = false)
    {
        if (!profileRead) return;
        Diagnostics.At(Stage.Pair);
        Discard();
        if (session == null) initialRoute = null;
        ShowShell(false);
        Enable(true);
        root.RequestedTheme = ElementTheme.Default;
        ResetColors();
        var intro = new StackPanel
        {
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
            MaxWidth = 410, Padding = new Thickness(24), Spacing = 12
        };
        const string addressLabel = "Computer address or pairing link";
        var address = new TextBox { Header = addressLabel, PlaceholderText = "https://studio.example.org" };
        var code = new TextBox { Header = "Pairing code", PlaceholderText = "ABCD-EFGH" };
        AutomationProperties.SetAutomationId(address, "PairAddress");
        AutomationProperties.SetAutomationId(code, "PairCode");
        AutomationProperties.SetName(address, addressLabel);
        AutomationProperties.SetName(code, "Pairing code");
        address.TextChanged += (_, _) =>
        {
            if (address.Text.Contains("#pair=") && Hubs.Pairing(address.Text, "") is { } pasted)
            {
                code.Text = pasted.Code;
                address.Text = Hubs.Origin(pasted.Hub);
            }
        };
        var error = new TextBlock { TextWrapping = TextWrapping.Wrap, Text = message ?? "" };
        AutomationProperties.SetLiveSetting(error, Microsoft.UI.Xaml.Automation.Peers.AutomationLiveSetting.Assertive);
        var connect = new Button
        {
            Content = "Pair this PC", HorizontalAlignment = HorizontalAlignment.Stretch,
            Style = (Style)Application.Current.Resources["AccentButtonStyle"]
        };
        AutomationProperties.SetAutomationId(connect, "PairSubmit");
        intro.Children.Add(Text("Pair with Crosstalk", 26, true));
        intro.Children.Add(new TextBlock { Text = "On your computer, open Crosstalk in the browser: Settings → This device → Paired devices → Pair a new device. Or run crosstalk-hub pair in a terminal there.", TextWrapping = TextWrapping.Wrap });
        var download = new HyperlinkButton { Content = "Get Microsoft Edge WebView2", Visibility = Visibility.Collapsed,
            NavigateUri = new Uri("https://developer.microsoft.com/microsoft-edge/webview2/") };
        intro.Children.Add(download);
        intro.Children.Add(address);
        intro.Children.Add(code);
        intro.Children.Add(error);
        intro.Children.Add(connect);
        if (session is { } prior)
        {
            address.Text = prior.Machines.Single(m => m.Home).Url;
            foreach (var other in prior.Machines.Where(m => !m.Home))
            {
                var open = new Button { Content = "Open " + Computer(other) };
                open.Click += async (_, _) => await SwitchComputer(prior, other);
                intro.Children.Add(open);
            }
            var back = new Button { Content = "Back", Visibility = ended ? Visibility.Collapsed : Visibility.Visible };
            back.Click += async (_, _) =>
            {
                try { await Connect(prior); }
                catch { Failed(); }
            };
            intro.Children.Add(back);
        }
        if (link is { } proposal)
        {
            address.Text = Hubs.Origin(proposal.Hub);
            code.Text = proposal.Code;
        }
        var form = new ScrollViewer { Content = intro, VerticalContentAlignment = VerticalAlignment.Center };
        _ = OfferLocalHub(intro, address);
        async Task Submit()
        {
            if (!connect.IsEnabled) return;
            if (!HasWebView())
            {
                error.Text = "Install Microsoft Edge WebView2 to open chats, then try again. Your pairing code hasn't been used.";
                download.Visibility = Visibility.Visible;
                return;
            }
            if (Hubs.Pairing(address.Text, code.Text) is not { } request)
            {
                error.Text = address.Text.Contains("#pair=") ? "This pairing link is incomplete. Copy the full link and try again."
                    : "Check the address and 8-character code. Use HTTPS outside your network.";
                return;
            }
            // Enter can arrive before TextChanged has split a pasted link.
            // Keep the code in just one place, including across a rejected attempt.
            address.Text = Hubs.Origin(request.Hub);
            code.Text = request.Code;
            var previous = session;
            if (previous != null && !await Ask("Replace your main sign-in?",
                $"The page at {request.Hub.Authority} will have access to all paired computers. Only continue if you trust it. Your drafts and settings will stay on this PC.", "Pair again")) return;
            if (session != previous || !browserSlot.Children.Contains(form)) return;
            foreach (var entry in intro.Children.OfType<Control>()) entry.IsEnabled = false;
            error.Text = "Pairing…";
            try
            {
                var fresh = await Hubs.PairAsync(request.Hub, request.Code);
                if (session != previous || !browserSlot.Children.Contains(form)) return;
                await Connect(previous?.ReplaceHome(fresh) ?? fresh, newPairing: true);
            }
            catch (Hubs.PairFailure failure)
            {
                if (failure.Rejected) code.Text = "";
                error.Text = failure.Message;
            }
            catch (Exception failure) when (failure is HttpRequestException or OperationCanceledException)
            {
                error.Text = failure is HttpRequestException { HttpRequestError: HttpRequestError.SecureConnectionError }
                    ? "Check the certificate on your computer and the date on this PC."
                    : "Can't reach your computer. Check the address and connection.";
            }
            catch (Exception failure) when (failure is JsonException or InvalidDataException)
            {
                error.Text = "This address didn't return a Crosstalk sign-in. Check the address and try again.";
            }
            catch (Exception failure)
            {
                Diagnostics.Failure(failure);
                error.Text = "Couldn't finish pairing. Try again.";
                if (browser != null) Failed();
            }
            finally { foreach (var entry in intro.Children.OfType<Control>()) entry.IsEnabled = true; }
        }
        connect.Click += async (_, _) => await Submit();
        foreach (var entry in new[] { address, code })
            entry.KeyDown += async (_, args) =>
            {
                if (args.Key != VirtualKey.Enter) return;
                args.Handled = true;
                if (entry == address && code.Text.Length == 0) code.Focus(FocusState.Keyboard);
                else await Submit();
            };
        browserSlot.Children.Add(form);
    }

    async Task OpenSaved()
    {
        profileRead = false;
        Session? saved;
        try { saved = demo ? null : store.Restore(); }
        catch (Exception error)
        {
            if (!capture) Diagnostics.Failure(error);
            ShowOpenError("Windows couldn't read your saved sign-in. Try again on this Windows account. Your drafts and sign-ins haven't been changed.");
            return;
        }
        await OpenProfile(saved);
    }

    async Task OpenProfile(Session? saved)
    {
        profileRead = true;
        try
        {
            if (pendingPair is { } link)
            {
                pendingPair = null;
                if (saved != null) ChangeSession(saved);
                Pair(link: link);
            }
            else if (!demo && saved == null) Pair();
            else await Connect(saved);
        }
        catch (Exception error) { Diagnostics.Failure(error); Failed(); }
    }

    void Failed()
    {
        if (capture) { Environment.Exit(2); return; }
        ShowOpenError();
    }

    void ShowOpenError(string? reason = null)
    {
        Discard();
        ShowShell(false);
        Enable(true);
        var box = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Spacing = 12 };
        box.Children.Add(Text("Can't open Crosstalk", 24, true));
        box.Children.Add(new TextBlock
        {
            Text = reason ?? (HasWebView() ? "The conversation window didn't open. Try again."
                : "Install Microsoft Edge WebView2 to open chats, then try again."),
            MaxWidth = 410, TextWrapping = TextWrapping.Wrap
        });
        var retry = new Button { Content = "Try again" };
        retry.Click += async (_, _) => await OpenSaved();
        box.Children.Add(retry);
        if (!profileRead)
        {
            var reset = new Button { Content = "Clear saved data…" };
            reset.Click += async (_, _) => await Forget(null);
            box.Children.Add(reset);
        }
        else if (!demo)
        {
            var other = new Button { Content = "Pair again" };
            other.Click += (_, _) => Pair();
            box.Children.Add(other);
        }
        browserSlot.Children.Add(box);
    }

    void Discard(bool keepRecovery = false)
    {
        away.Stop();
        if (!keepRecovery) { HideRecovery(); pairingAttempt = null; }
        legacyPage = false;
        failureReason = null;
        ready = false;
        receipts.Clear();
        activeMachine = "";
        activeRoom = null;
        saveTimer.Stop();
        watchdog.Stop();
        watchdog.Interval = TimeSpan.FromSeconds(8);
        initializingView = waitingForPage = false;
        retryTimer.Stop();
        disconnected = reconnect.IsOpen = false;
        loading.Visibility = opening.Visibility = Visibility.Collapsed;
        origin = null;
        bootstrap = null;
        chats = null;
        chrome = null;
        var old = browser;
        browser = null;
        old?.Close();
        browserSlot.Children.Clear();
        Enable(true);
        ResetControls();
        sidebar.MenuItems.Clear();
        sidebar.FooterMenuItems.Clear();
        sidebar.PaneHeader = null;
        header.Children.Clear();
        tabs.Children.Clear();
        search.Text = "";
        webOnly = false;
    }

#if CROSSTALK_FIXTURE
    static string Sample(string name) => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Demo", name));
#endif
    async Task Connect(Session? session, bool newPairing = false, bool retry = false)
    {
        Discard(keepRecovery: retry);
        ShowShell(false);
        Diagnostics.At(Stage.Environment);
        if (!newPairing && session != null) ChangeSession(session);
        if (!retry && !demo && session != null)
        {
            opening.Text = "Connecting to " + Computer(session.Machines.Single(m => m.Home)) + "…";
            loading.Visibility = opening.Visibility = Visibility.Visible;
        }
        pairingAttempt = newPairing ? session : null;
        if (!demo)
        {
            initializingView = true;
            watchdog.Start();
        }
        var view = new WebView2 { DefaultBackgroundColor = Microsoft.UI.Colors.Transparent };
        AutomationProperties.SetName(view, "Conversation and settings");
        browser = view;
        browserSlot.Children.Add(view);
#if CROSSTALK_FIXTURE
        var folder = Path.Combine(Path.GetTempPath(), "Crosstalk-Fixture");
#else
        var folder = Path.Combine(Diagnostics.Folder, "WebView");
#endif
        try
        {
            var environment = await CoreWebView2Environment.CreateWithOptionsAsync(null, folder, null);
            if (browser != view) return;
            var options = environment.CreateCoreWebView2ControllerOptions();
            Diagnostics.At(Stage.Controller);
            options.IsInPrivateModeEnabled = demo;
            await view.EnsureCoreWebView2Async(environment, options);
            if (browser != view) return;
            if (newPairing)
            {
                // A timeout discards this view and keeps the redeemed session
                // in memory for Retry. Late completions cannot replace a newer login.
                // Repair preserves this profile, including the page's drafts and preferences.
                if (this.session == null) await view.CoreWebView2.Profile.ClearBrowsingDataAsync();
                if (browser != view) return;
                if (session == null || SessionStore.Home(session) is not { } home ||
                    !store.Save(home, session)) throw new InvalidDataException();
                pairingAttempt = null;
                if (this.session == null) computerNames.Clear();
            }
        }
        catch (Exception) when (browser != view) { return; }
        catch (Exception) when (pairingAttempt != null)
        {
            // The one-use code is already spent. Retry creates the controller
            // and saves this response without another request to /api/pair.
            var redeemed = pairingAttempt;
            Discard(keepRecovery: true);
            HideRecovery();
            ShowRecovery(redeemed, "Couldn't finish saving the sign-in on this PC. Try again here without a new code.", startup: true);
            return;
        }
        initializingView = false;
        var core = view.CoreWebView2;
        core.Settings.IsBuiltInErrorPageEnabled = false;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
        core.Settings.IsPinchZoomEnabled = false;
        core.ContextMenuRequested += (_, e) =>
        {
            for (var i = e.MenuItems.Count - 1; i >= 0; i--)
                if (e.MenuItems[i].Name is not ("copy" or "cut" or "paste" or "pasteAndMatchStyle" or "selectAll" or
                    "undo" or "redo" or "copyLinkToClipboard" or "copyImage")) e.MenuItems.RemoveAt(i);
            if (e.MenuItems.Count == 0) e.Handled = true;
        };
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
#if CROSSTALK_FIXTURE
        if (measureReference)
        {
            watchdog.Stop();
            await AuditReference(view);
            watchdog.Start();
        }
#endif
        if (isDesktop) ConfigureFiles(view, core);
        else core.DownloadStarting += (_, e) => e.Cancel = true;
        core.NewWindowRequested += async (_, e) =>
        {
            e.Handled = true;
            if (isDesktop && e.IsUserInitiated && this.session is { } current &&
                Destination.ChatLink(current, e.Uri) is { } link)
            {
                var source = current.Machines.Single(m => m.Url == Hubs.Origin(link));
                DispatcherQueue.TryEnqueue(() => Desktop.Open(new Destination(source.Key, link.Fragment)));
                return;
            }
            if (!demo && e.IsUserInitiated && Hubs.External(e.Uri, out var url)) await Launcher.LaunchUriAsync(url);
        };
        core.NavigationCompleted += async (_, e) =>
        {
            if (view != browser || (!demo && origin == null)) return;
            if (!e.IsSuccess || e.HttpStatusCode >= 400)
            {
                if (e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                {
                    bool certificate = e.WebErrorStatus.ToString().Contains("Certificate", StringComparison.Ordinal);
                    failureReason = certificate ? "Check the computer’s certificate and the date on this PC."
                        : e.HttpStatusCode is 502 or 503 ? "Crosstalk isn't running on this computer."
                        : e.HttpStatusCode >= 400 ? $"The computer returned HTTP {e.HttpStatusCode}. Check the address."
                        : "Check the address and connection. Crosstalk will keep trying.";
                    if (recovery != null)
                        DispatcherQueue.TryEnqueue(() => { if (browser == view && failureReason != null) NavigationFailed(failureReason); });
                    else if (!watchdog.IsEnabled) watchdog.Start();
                }
                return;
            }
            failureReason = null;
            if (demo || ready) LoadedPage();
            else
            {
                // A pre-bridge page can be usable without ever sending ready.
                try
                {
                    if (await core.ExecuteScriptAsync("Boolean(document.body?.innerText.trim() || document.querySelector('input,canvas,button'))") == "true"
                        && view == browser && origin != null && Hubs.OnApplication(origin, core.Source))
                    {
                        // Keep the readiness watchdog. A modern page may still
                        // be starting its bridge after the first content paint.
                        HideRecovery();
                        loading.Visibility = opening.Visibility = Visibility.Collapsed;
                    }
                }
                catch { /* Keep the watchdog running. */ }
            }
#if CROSSTALK_FIXTURE
            if (demo && capture)
            {
                try
                {
                    await Task.Delay(1200);
                    Diagnostics.At(Stage.Capture);
                    await Snapshot.SaveAsync(root, view, dark ? "phase1-windows-dark.png" : "phase1-windows-light.png");
                    DispatcherQueue.TryEnqueue(Close);
                }
                catch (Exception failure) { Diagnostics.Failure(failure); Environment.Exit(3); }
            }
#endif
        };
        Diagnostics.At(Stage.Navigation);
#if CROSSTALK_FIXTURE
        if (demo)
        {
            core.Profile.PreferredColorScheme = demoScheme;
            ApplyList((Chats)Bridge.Decode(Sample("list.json"))!);
            ApplyChrome((Chrome)Bridge.Decode(Sample("chrome.json"))!);
            ShowShell(true);
            core.NavigateToString(Sample("demo.html"));
            return;
        }
#endif
        origin = SessionStore.Home(session!)!;
        ChangeSession(session);
        if (newPairing) await SaveSnapshot(null);
        if (restoreChat && !newPairing && initialRoute == null && isDesktop)
        {
            var snapshot = await LoadSnapshot(session!);
            if (browser != view) return;
            if (snapshot?.ComputerNames != null)
                foreach (var item in snapshot.ComputerNames) computerNames[item.Key] = item.Value;
            opening.Text = "Connecting to " + Computer(session!.Machines.Single(m => m.Home)) + "…";
            initialRoute ??= snapshot?.Selected;
        }
        restoreChat = false;
        core.ProcessFailed += (_, args) =>
        {
            if (browser != view || args.ProcessFailedKind is not (CoreWebView2ProcessFailedKind.BrowserProcessExited
                or CoreWebView2ProcessFailedKind.RenderProcessExited)) return;
            DispatcherQueue.TryEnqueue(() => { if (browser == view) NavigationFailed("The conversation page closed unexpectedly. Crosstalk will reopen it."); });
        };
        core.ContentLoading += (_, _) =>
        {
            if (browser != view || origin == null) return;
            legacyPage = false;
            failureReason = null;
            ready = false;
            receipts.Clear();
            activeMachine = "";
            activeRoom = null;
            RetireCommands();
            if (!watchdog.IsEnabled) watchdog.Start();
            ShowShell(false);
        };
        core.NavigationStarting += async (_, e) =>
        {
            if (origin == null && e.Uri == "about:blank") return;
            if (origin != null && Hubs.OnApplication(origin, e.Uri)) return;
            e.Cancel = true;
            if (e.IsUserInitiated && Hubs.External(e.Uri, out var url)) await Launcher.LaunchUriAsync(url);
        };
        // The top-level event is independent of CoreWebView2Frame.WebMessageReceived.
        core.WebMessageReceived += async (_, e) =>
        {
            if (view != browser || origin is null || !Hubs.OnApplication(origin, e.Source) || !Hubs.OnApplication(origin, core.Source)) return;
            string message;
            try { message = e.TryGetWebMessageAsString(); }
            catch (ArgumentException) { return; }
            try
            {
                var payload = Bridge.Decode(message);
                if (payload is Ready) { Diagnostics.At(Stage.Ready); ready = true; legacyPage = false; LoadedPage(); chrome = null; chats = null; State(); RefreshDeviceSettings(); TellUpdate(); DeliverPending(); return; }
                // A pre-bridge page has no ready event. It can still remove a
                // sign-in through the guarded, in-memory legacy storage shim.
                if (!ready && payload is not Session) return;
                switch (payload)
                {
                    case WindowKey key when !webOnly && active && chrome?.Screen.Modal == false &&
                        chrome.Rev == key.Rev && commandKeys.Values.Contains(key.Act): Act(key.Act); break;
                    case Chrome bar when chrome == null || bar.Rev >= chrome.Rev: Diagnostics.At(Stage.Chrome); ApplyChrome(bar); break;
                    case Chats list when chats == null || list.Rev >= chats.Rev: Diagnostics.At(Stage.List); ApplyList(list); Delivered(list); break;
                    case Look appearance: Diagnostics.At(Stage.Look); ApplyLook(appearance); break;
                    case Menu menu: ShowMenu(menu); break;
                    case Alert alert: await ShowAlert(alert); break;
                    case Link { T: "open" } link when Hubs.External(link.Url, out var url): await Launcher.LaunchUriAsync(url); break;
                    case Link { T: "window" } link when isDesktop && active:
                        var target = new Destination(link.Machine ?? activeMachine, link.Url);
                        if (target.Available(this.session)) Desktop.Open(target);
                        break;
                    case Link { T: "save" or "share" or "preview" } link when isDesktop: await FileAction(link); break;
                    case ConnectionState connection: ReportConnection(connection); break;
                    case Composed receipt:
                        receipts.Complete(receipt, replyStore, this.session);
                        break;
                    case Badge badge when isDesktop && Desktop.Primary(this): Desktop.Badge(badge.Count); break;
                    case Seen seen when isDesktop && !string.IsNullOrEmpty(seen.Tag):
                        if (this.session?.Machines.FirstOrDefault(m => m.Key == (seen.Machine ?? "")) is { } source)
                            Notifications.Remove(source, seen.Tag);
                        break;
                    // The page noticed it by itself, whichever window is in front.
                    case ActionMessage { T: "setting", Act: "native.update.found" } found when isDesktop:
                        SelfUpdate.Start(SelfUpdate.Offered(found.Value.GetString()!, now: false));
                        break;
                    case ActionMessage { T: "setting" } setting when isDesktop && active:
                        if (setting.Act == "native.update") SelfUpdate.Start(SelfUpdate.Offered(setting.Value.GetString()!, now: true));
                        else if (setting.Act == "native.update.now") SelfUpdate.Start(SelfUpdate.Install(asked: true));
                        else if (setting.Act == "native.update.auto") SelfUpdate.Start(SelfUpdate.Automatic(setting.Value.GetBoolean()));
                        else if (setting.Act == "windows.notifications") await SetNotifications(setting.Value.GetBoolean());
                        else if (setting.Act == "preferences") await PreferencesDialog();
                        else if (setting.Act == "new.window") Desktop.Open();
                        else if (setting.Act == "paste.draft") await ImportDraft();
                        break;
                    case Session update:
                        Diagnostics.At(Stage.Session);
                        if (update.Ended is { } reason)
                        {
                            // Don't dispose WebView2 from within its own message callback.
                            ready = false;
                            origin = null;
                            DispatcherQueue.TryEnqueue(() => { if (browser == view) Pair(reason, ended: true); });
                            break;
                        }
                        if (!store.Save(origin, update)) break;
                        if (update.Machines.Length == 0)
                        {
                            saveTimer.Stop();
                            ready = false;
                            ChangeSession(null);
                            var clearNames = SaveSnapshot(null);
                            await SignOut(view);
                            await clearNames;
                        }
                        else if (this.session?.Machines.SequenceEqual(update.Machines) != true)
                        {
                            ChangeSession(update);
                            await InstallBootstrap(core, update);
                        }
                        break;
                }
            }
            catch (Exception failure)
            {
                Diagnostics.Failure(failure);
                if (browser == view && !capture) await Ask("The app couldn't finish that action", "Check the connection and try again.");
                else if (browser == view) Failed();
            }
        };
        await InstallBootstrap(core, session!);
#if CROSSTALK_FIXTURE
        if (delayNavigation) await VerifySlowOpening(view);
#endif
        if (browser == view && origin != null) core.Navigate(origin.AbsoluteUri);
    }

    async Task SignOut(WebView2 view)
    {
        Diagnostics.At(Stage.Clear);
        ready = false;
        origin = null;
        var core = view.CoreWebView2;
        if (bootstrap != null) core.RemoveScriptToExecuteOnDocumentCreated(bootstrap);
        // Unload the signed-out page before clearing storage so it can't save a draft on unload.
        var blank = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        void Completed(CoreWebView2 sender, CoreWebView2NavigationCompletedEventArgs args)
        {
            if (args.IsSuccess && sender.Source == "about:blank") blank.TrySetResult();
        }
        core.NavigationCompleted += Completed;
        try
        {
            core.Navigate("about:blank");
            await blank.Task.WaitAsync(TimeSpan.FromSeconds(8));
        }
        finally
        {
            core.NavigationCompleted -= Completed;
            await core.Profile.ClearBrowsingDataAsync();
        }
        if (browser == view) Pair();
    }

    readonly SemaphoreSlim installing = new(1, 1);
    async Task InstallBootstrap(CoreWebView2 core, Session saved)
    {
        await installing.WaitAsync();
        try
        {
            if (origin == null || browser?.CoreWebView2 != core || session != saved) return;
            var script = Bridge.Bootstrap(origin, saved, Appearance(), Installed, Notifications.Available, Legacy.Value, Build, Preferences.Current.Notes, Notifications.Permission);
            if (bootstrap != null) core.RemoveScriptToExecuteOnDocumentCreated(bootstrap);
            bootstrap = null;
            var id = await core.AddScriptToExecuteOnDocumentCreatedAsync(script);
            if (origin == null || browser?.CoreWebView2 != core || session != saved)
                core.RemoveScriptToExecuteOnDocumentCreated(id);
            else bootstrap = id;
        }
        finally { installing.Release(); }
    }

    object Appearance()
    {
        var ui = new UISettings();
        var accent = ui.GetColorValue(UIColorType.Accent);
        return new
        {
            t = "look", scheme = (platformTheme == ElementTheme.Default ? root.ActualTheme : platformTheme)
                == ElementTheme.Dark ? "dark" : "light",
            accent = $"#{accent.R:X2}{accent.G:X2}{accent.B:X2}",
            contrast = new AccessibilitySettings().HighContrast, reduceTransparency = !ui.AdvancedEffectsEnabled,
            // WinUI already multiplies WebView2 rasterization by UISettings.TextScaleFactor.
            reduceMotion = !ui.AnimationsEnabled, textScale = 1
        };
    }

    void Send(object message)
    {
        if (ready && browser?.CoreWebView2 is { } core && origin is not null && Hubs.OnApplication(origin, core.Source))
            core.PostWebMessageAsString(JsonSerializer.Serialize(message, Bridge.Json));
    }
    void State() => Send(new { t = "state", active, width = browserSlot.ActualWidth, insets = new { top = 0, left = 0, right = 0, bottom = 0 } });
    void Act(string? act, string? value = null)
    {
        if (string.IsNullOrEmpty(act) || chrome?.Screen.Modal == true) return;
        if (act == "focus.search" && !webOnly)
        {
            SetPaneOpen(true);
            search.Focus(FocusState.Programmatic);
            return;
        }
        if (value != null) Send(new { t = "act", act, value });
        else Send(new { t = "act", act });
    }
}
