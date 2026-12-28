using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.Web.WebView2.Core;
using System.Diagnostics;
using System.Text.Json;
using System.Xml.Linq;
using Windows.Storage;
using Microsoft.Windows.AppNotifications;

namespace Crosstalk;

// Compiled only by the Fixture configuration, on an isolated Windows runner.
internal sealed partial class Shell
{
    sealed class MemoryOnly : ISecrets
    {
        string? entry;
        internal bool RefuseReadOnce;
        public string? Read()
        {
            if (RefuseReadOnce) { RefuseReadOnce = false; throw new UnauthorizedAccessException(); }
            return entry;
        }
        internal bool RefuseOnce;
        public void Write(string? value)
        {
            if (RefuseOnce) { RefuseOnce = false; throw new IOException(); }
            entry = value;
        }
    }

    static readonly Uri TestHub = new("http://127.0.0.1:8451");
    int stage;
    bool measureReference;
    AxeReport? reference;

    async Task RunFixture()
    {
        bool complete = false;
        Closed += (_, _) => { if (!complete) Environment.Exit(17); };
        stage = 10;
        try
        {
            var launch = Stopwatch.StartNew();
            string[] args = Environment.GetCommandLineArgs();
            bool preview = args.Contains("--preview");
            bool restored = args.Contains("--restore");
            if (!capture || demo || !Console.IsInputRedirected ||
                Hubs.Pairing(TestHub.AbsoluteUri, Console.ReadLine() ?? "") is not { } request)
                throw new InvalidDataException();
            stage = 11;
            var session = await Hubs.PairAsync(request.Hub, request.Code);
            if (!store.Save(request.Hub, session) || store.Restore() is not { } saved) throw new InvalidDataException();
            stage = 12;
            measureReference = preview;
            if (preview) platformTheme = root.RequestedTheme = ElementTheme.Light;
            if (restored) await CheckReadFailure(saved);
            await OpenProfile(saved);
            await Until(() => ready && chats is not null && chrome is not null && !webOnly);
            Console.Error.WriteLine($"Paired and received the native list and bar in {launch.ElapsedMilliseconds} ms.");
            if (args.Contains("--scale-100")) await CompareText(1);
            else if (args.Contains("--scale-130")) await CompareText(1.30);
            else if (args.Contains("--scale-200")) await CompareText(2);
            else if (args.Contains("--scale-225")) await CompareText(2.25);
            else if (preview) await Preview();
            else
            {
                await OpenGarden();
                if (restored) await CheckProfile(saved);
                else await ApprovalAndDraft();
            }
            complete = true;
            Close();
        }
        catch (Exception error)
        {
            Diagnostics.Failure(error);
            Environment.Exit(stage);
        }
    }

    async Task CheckReadFailure(Session saved)
    {
        var peer = new Machine("https://shed.invalid", "Garden shed", "https://shed.invalid", "fictional", false);
        var linked = new Session([.. saved.Machines, peer]);
        if (!store.Save(TestHub, linked)) throw new InvalidDataException();
        var draft = replyStore.Keep(peer, "garden", "Water the herbs");
        // Cold protocol activation, then a second activation while the retry
        // screen is visible. Neither may replace an unreadable profile.
        OfferPairing((TestHub, "COLD-TEST"));
        secrets.RefuseReadOnce = true;
        await OpenSaved();
        if (pendingPair?.Code != "COLD-TEST") throw new InvalidDataException("A cold activation was lost.");
        OfferPairing((TestHub, "LINK-TEST"));
        if (profileRead || browser != null || browserSlot.Children.Count != 1 || browserSlot.Children[0] is not StackPanel error ||
            !error.Children.OfType<Button>().Any(b => Equals(b.Content, "Try again")) ||
            !error.Children.OfType<Button>().Any(b => Equals(b.Content, "Clear saved data…")) ||
            error.Children.OfType<Button>().Any(b => Equals(b.Content, "Pair again")) ||
            store.Restore()?.Machines.SequenceEqual(linked.Machines) != true || !replyStore.Contains(draft.Id))
            throw new InvalidDataException("An unreadable profile must not be replaced by a pairing link.");
        await OpenSaved();
        if (!profileRead || pendingPair != null || session?.Machines.SequenceEqual(linked.Machines) != true ||
            browserSlot.Children.OfType<ScrollViewer>().Single().Content is not StackPanel form ||
            form.Children.OfType<TextBox>().Last().Text != "LINK-TEST" || !replyStore.Contains(draft.Id))
            throw new InvalidDataException("Retry must restore the profile before opening the pending link.");
        replyStore.Delete(draft.Id);
        if (!store.Save(TestHub, saved)) throw new InvalidDataException();
        Console.Error.WriteLine("Windows kept both sign-ins and the draft while pairing links waited for a successful read.");
    }

    // Closing a WebView2 lets other waiting work run before Pair has put its form up,
    // so the page being gone doesn't mean pairing is on screen yet.
    bool PairingShown => browser == null && browserSlot.Children.OfType<ScrollViewer>().Any();

    static async Task Until(Func<bool> predicate)
    {
        for (int i = 0; i < 100; i++)
        {
            if (predicate()) return;
            await Task.Delay(200);
        }
        throw new TimeoutException();
    }

    async Task<string> Evaluate(string javascript)
    {
        if (!ready || browser?.CoreWebView2 is not { } core || !Hubs.OnApplication(TestHub, core.Source))
            throw new InvalidOperationException();
        return await core.ExecuteScriptAsync(javascript);
    }

    async Task WaitFor(string javascript)
    {
        for (int i = 0; i < 100; i++)
        {
            if (await Evaluate(javascript) == "true") return;
            await Task.Delay(200);
        }
        throw new TimeoutException();
    }

    async Task CompareText(double expected)
    {
        // The list scene picks Windows' own look. The app starts in Crosstalk's.
        await WaitFor("window.ctPreview?.('list','light') === true");
        await WaitFor("window.ctPreview?.('chat','light') === true");
        double actual = new Windows.UI.ViewManagement.UISettings().TextScaleFactor;
        if (Math.Abs(actual - expected) > .02)
        {
            Console.Error.WriteLine($"System text scale unavailable on this worker: requested {expected:P0}, Windows reported {actual:P0}.");
            Environment.Exit(77); // Report unsupported system settings separately from measurements.
        }
        // Measure an existing run in the fictional chat. Styling a second element
        // would miss a rule that accidentally scales just the visible message.
        var result = await Evaluate("""
            (() => {
              const parent = document.querySelector(".msg.agent .md p");
              const walker = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT);
              const text = walker.nextNode();
              const word = /[A-Za-z]{5,}/.exec(text.data);
              const range = document.createRange();
              range.setStart(text, word.index);
              range.setEnd(text, word.index + word[0].length);
              const style = getComputedStyle(text.parentElement);
              return {word:range.toString(), width:range.getBoundingClientRect().width * devicePixelRatio,
                      size:parseFloat(style.fontSize), weight:parseInt(style.fontWeight, 10),
                      family:style.fontFamily.split(",")[0].replace(/["']/g, "").trim(),
                      scale:Number(style.getPropertyValue("--native-scale"))};
            })()
            """);
        using var values = JsonDocument.Parse(result);
        var run = values.RootElement;
        if (run.GetProperty("scale").GetDouble() != 1) throw new InvalidDataException();
        var label = Text(run.GetProperty("word").GetString(), run.GetProperty("size").GetDouble(),
                         run.GetProperty("weight").GetInt32() >= 600);
        label.HorizontalAlignment = HorizontalAlignment.Left;
        label.FontFamily = new Microsoft.UI.Xaml.Media.FontFamily(run.GetProperty("family").GetString()!);
        Place(root, label, 1);
        await Task.Delay(300);
        double page = run.GetProperty("width").GetDouble();
        double native = label.ActualWidth * root.XamlRoot.RasterizationScale;
        label.IsTextScaleFactorEnabled = false;
        await Task.Delay(300);
        double baseline = label.ActualWidth * root.XamlRoot.RasterizationScale;
        root.Children.Remove(label);
        Console.Error.WriteLine($"System text {actual:P0}, nominal {label.FontSize:F1}px, existing message word {page:F1}px vs Windows label {native:F1}px, unscaled label {baseline:F1}px.");
        if (expected >= 2) await CaptureSystemText(expected);
        if (page <= 0 || native <= 0 || baseline <= 0 || Math.Abs(page / native - 1) > .15 ||
            Math.Abs(page / (baseline * expected) - 1) > .06) throw new InvalidDataException();
    }

    static TextBlock? VisibleTitle(DependencyObject node, string title)
    {
        if (node is TextBlock { IsTextScaleFactorEnabled: true, ActualWidth: > 0, ActualHeight: > 0 } text &&
            text.Text == title) return text;
        for (int i = 0; i < Microsoft.UI.Xaml.Media.VisualTreeHelper.GetChildrenCount(node); i++)
            if (VisibleTitle(Microsoft.UI.Xaml.Media.VisualTreeHelper.GetChild(node, i), title) is { } match) return match;
        return null;
    }

    async Task CaptureSystemText(double expected)
    {
        // Preserve real Windows text scaling. Only the direction and the
        // web page's contrast preference are simulated for this capture.
        stage = 45;
        platformTheme = root.RequestedTheme = ElementTheme.Light;
        browser!.CoreWebView2.Profile.PreferredColorScheme = CoreWebView2PreferredColorScheme.Light;
        root.FlowDirection = FlowDirection.RightToLeft;
        await Evaluate("document.documentElement.dir = 'rtl'");
        Send(new { t = "look", scheme = "light", textScale = 1, contrast = true, reduceMotion = true, reduceTransparency = true });
        await WaitFor("""
            document.documentElement.dir === "rtl" &&
            document.documentElement.hasAttribute("data-native-contrast") &&
            document.documentElement.hasAttribute("data-native-still") &&
            document.documentElement.style.getPropertyValue("--native-scale") === "1" &&
            document.fonts.status === "loaded"
            """);
        await Task.Delay(700);
        double actual = new Windows.UI.ViewManagement.UISettings().TextScaleFactor;
        if (fixtureTextScale != 1 || Math.Abs(actual - expected) > .02 ||
            root.FlowDirection != FlowDirection.RightToLeft || !PaneOpen ||
            VisibleTitle(header, "Garden planner") is not { } label)
            throw new InvalidDataException("Missing system text setting or native chat title.");
        var path = $"a-windows-rtl-system-{(int)Math.Round(expected * 100)}.png";
        await CheckCapture("chat", "light");
        await Snapshot.SaveAsync(root, browser, path);
        Console.Error.WriteLine($"Captured {path}, Windows text {actual:P0}, native title {label.ActualHeight:F1} DIP. RTL and page contrast simulated.");
    }

    // The app's requested scheme is only an input. A late look packet from
    // the preceding scene must not turn a dark capture into a light one.
    async Task CheckCapture(string scene, string scheme)
    {
        bool dark = scheme == "dark";
        var expected = dark ? ElementTheme.Dark : ElementTheme.Light;
        var theme = scene switch
        {
            "custom" => dark ? "ocean" : "paper",
            "console" => dark ? "xbox" : "wii",
            _ => "windows"
        };
        if (root.ActualTheme != expected || title.ActualTheme != expected ||
            (!webOnly && (sidebar.ActualTheme != expected || header.ActualTheme != expected)))
            throw new InvalidDataException($"Unexpected WinUI scheme in {scene}-{scheme}.");
        var correct = await Evaluate($$"""
            (() => {
              const root = document.documentElement;
              const d = root.dataset, style = getComputedStyle(root);
              if (d.scheme !== "{{scheme}}" || style.colorScheme !== "{{scheme}}") return false;
              const theme = "{{theme}}";
              if (theme === "windows") return d.platformLook === "windows" && !d.era;
              return d.theme === theme && !d.platformLook &&
                     ("{{scene}}" === "console" ? d.era === theme : !d.era);
            })()
            """);
        if (correct != "true") throw new InvalidDataException($"Unexpected page theme in {scene}-{scheme}.");
        if (scene == "sheet")
        {
            // Both the older dialog packet and the room-under-sheet packet
            // must preserve the actual header and retire every accelerator.
            if (chrome?.Screen is not { Modal: true } screen ||
                (screen.Id != "dialog" && (screen.Id != "room" || screen.Title != "Garden planner")) ||
                smoke.Visibility != Visibility.Visible || commandKeys.Count != 0 || root.KeyboardAccelerators.Count != 0 ||
                VisibleTitle(header, "Garden planner") == null ||
                await Evaluate("""document.querySelector('.dialog[aria-modal="true"] .dialog-head h3')?.offsetHeight > 0""") != "true")
                throw new InvalidDataException("A sheet must keep its own heading above the dimmed chat and retire commands.");
            Console.Error.WriteLine($"Verified sheet over chat with {screen.Id} chrome.");
        }
        Console.Error.WriteLine($"Verified WinUI and page {scheme} for {scene} ({theme}).");
    }

    async Task Preview()
    {
        stage = 30;
        var findings = false;
        foreach (string scheme in new[] { "light", "dark" })
        {
            platformTheme = root.RequestedTheme = scheme == "light" ? ElementTheme.Light : ElementTheme.Dark;
            browser!.CoreWebView2.Profile.PreferredColorScheme = scheme == "light"
                ? CoreWebView2PreferredColorScheme.Light : CoreWebView2PreferredColorScheme.Dark;
            Send(Appearance());
            foreach (string scene in new[] { "list", "chat", "sheet", "settings", "custom", "console" })
            {
                string name = $"a-windows-{scene}-{scheme}.png";
                Console.Error.WriteLine($"Opening {name}");
                await WaitFor($"window.ctPreview?.('{scene}', '{scheme}') === true");
                await Task.Delay(600);
                if (scene == "console")
                {
                    if (!webOnly || PaneOpen || paneSpace.ActualWidth > 1 || title.IsPaneToggleButtonVisible ||
                        header.Visibility != Visibility.Collapsed || browserSlot.ActualWidth < root.ActualWidth - 20)
                        throw new InvalidDataException("The web theme did not receive the full window.");
                }
                else if (webOnly || !PaneOpen || sidebar.ActualWidth < PaneWidth - 1 ||
                         paneSpace.ActualWidth < PaneWidth - 1 || header.ActualHeight < 1)
                    throw new InvalidDataException("The native list or chat bar did not return.");
                await CheckCapture(scene, scheme);
                Diagnostics.At(CrashNote.Stage.Capture);
                await Snapshot.SaveAsync(root, browser, name);
                if (scene == "chat" && scheme == "light")
                {
                    findings |= await Audit();
                    await CheckBars();
                }
                if (scene == "sheet")
                {
                    Back();
                    await Until(() => chrome?.Screen.Modal == false && smoke.Visibility == Visibility.Collapsed);
                    await WaitFor("""!document.querySelector('.dialog[aria-modal="true"]')""");
                    Console.Error.WriteLine("Native Back dismissed the page's sheet.");
                }
                stage++;
            }
        }
        stage = 42;
        platformTheme = root.RequestedTheme = ElementTheme.Light;
        browser!.CoreWebView2.Profile.PreferredColorScheme = CoreWebView2PreferredColorScheme.Light;
        await WaitFor("window.ctPreview?.('list','light') === true");
        await WaitFor("window.ctPreview?.('chat','light') === true");
        // Exercise the same bridge inputs without changing a runner's user settings.
        root.FlowDirection = FlowDirection.RightToLeft;
        fixtureTextScale = 2.25;
        await Evaluate("document.documentElement.dir = 'rtl'");
        Send(new { t = "look", scheme = "light", textScale = 2.25, contrast = true, reduceMotion = true, reduceTransparency = true });
        await WaitFor("""
            document.documentElement.hasAttribute("data-native-contrast") &&
            document.documentElement.hasAttribute("data-native-still") &&
            document.documentElement.style.getPropertyValue("--native-scale") === "2.25"
            """);
        await Task.Delay(700);
        await CheckCapture("chat", "light");
        await Snapshot.SaveAsync(root, browser, "a-windows-accessibility-rtl.png");
        findings |= await Audit();
        stage = 44;
        await CheckPaneLayout();
        if (findings) { stage = 43; throw new InvalidDataException("Review the Windows accessibility findings above."); }
    }

    async Task CheckBars()
    {
        // Drive the production bars with synthetic states. No release request or file transfer.
        var room = activeRoom;
        ReportConnection(new("", "Studio", "closed", true, room));
        using var cancel = new CancellationTokenSource();
        using var line = new ProgressLine(transfers, "Saving Planting plan.pdf", cancel.Token);
        line.Reporter.Report(new TransferCount(310, 1000));
        await Until(() => reconnect.IsOpen && reconnect.ActualHeight > 0 && transfers.ActualHeight > 0);
        await Task.Delay(600);
        double bottom = 0;
        foreach (var item in new FrameworkElement[] { header, reconnect, transfers, browserSlot })
        {
            double top = item.TransformToVisual(body).TransformPoint(new Windows.Foundation.Point(0, 0)).Y;
            if (item.ActualHeight < 1 || top + 1 < bottom) throw new InvalidDataException("Status rows overlap.");
            bottom = top + item.ActualHeight;
        }
        await Snapshot.SaveAsync(root, browser!, "a-windows-bars-light.png");
        ReportConnection(new("", "Studio", "open", true, room));
        Console.Error.WriteLine("Measured separate status rows between the header and the page.");
    }

    async Task CheckPaneLayout()
    {
        var before = AppWindow.Size;
        var page = browser;
        SetPaneOpen(false);
        await Until(() => !PaneOpen && paneSpace.ActualWidth < 1 && body.ActualWidth >= root.ActualWidth - 1);
        SetPaneOpen(true);
        await Until(() => PaneOpen && paneSpace.ActualWidth >= PaneWidth - 1);
        try
        {
            AppWindow.Resize(new Windows.Graphics.SizeInt32(760, before.Height));
            await Until(() => compact && !PaneOpen && paneSpace.ActualWidth < 1);
            SetPaneOpen(true);
            await Until(() => PaneOpen && paneShade.Visibility == Visibility.Visible &&
                paneHost.ActualWidth >= PaneWidth - 1 && body.ActualWidth >= root.ActualWidth - 1);
            SetPaneOpen(false);
            if (paneShade.Visibility != Visibility.Collapsed || !body.IsHitTestVisible)
                throw new InvalidDataException("The compact navigation overlay did not dismiss.");
        }
        finally { AppWindow.Resize(before); }
        await Until(() => !compact && PaneOpen && paneSpace.ActualWidth >= PaneWidth - 1);
        if (!ready || browser != page) throw new InvalidDataException("Changing the sidebar replaced the conversation.");
        Console.Error.WriteLine("Verified desktop and compact navigation with one WebView2.");
    }

    // Axe.Windows directs Chromium documents to a web scanner. Read the
    // actual WebView2 accessibility tree, not the page's HTML attributes.
    // Never emit accessible names or DOM contents into the test report.
    async Task AuditDocument()
    {
        var core = browser!.CoreWebView2;
        if (!Hubs.OnApplication(TestHub, core.Source)) throw new InvalidOperationException();
        using var tree = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Accessibility.getFullAXTree", "{}"));
        static string? TextValue(JsonElement node, string property) =>
            node.TryGetProperty(property, out var data) && data.TryGetProperty("value", out var value)
            && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        int checkedControls = 0, invalid = 0;
        bool message = false, button = false;
        foreach (var node in tree.RootElement.GetProperty("nodes").EnumerateArray())
        {
            if (node.GetProperty("ignored").GetBoolean()) continue;
            var role = TextValue(node, "role");
            if (role is not ("button" or "textbox" or "link" or "checkbox" or "switch" or "combobox" or "radio")) continue;
            var name = TextValue(node, "name");
            checkedControls++;
            message |= role == "textbox" && name == "Message";
            button |= role == "button";
            if (string.IsNullOrWhiteSpace(name))
            {
                Console.Error.WriteLine($"WebView2 unnamed {role}.");
                invalid++;
            }
            var id = node.GetProperty("backendDOMNodeId").GetInt32();
            using var response = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("DOM.getBoxModel",
                JsonSerializer.Serialize(new { backendNodeId = id })));
            var box = response.RootElement.GetProperty("model");
            if ((long)box.GetProperty("width").GetInt32() * box.GetProperty("height").GetInt32() < 25)
            {
                Console.Error.WriteLine($"WebView2 missing or small bounds for {role}.");
                invalid++;
            }
        }
        Console.Error.WriteLine($"WebView2 inspected {checkedControls} controls, {invalid} finding(s).");
        if (!message || !button || invalid != 0) throw new InvalidDataException("WebView2 accessibility check failed.");
    }

    // Before installing any bridge code, measure the installed runtime in
    // the same visible control with a plain, local document and no app content.
    async Task AuditReference(WebView2 view)
    {
        measureReference = false;
        var core = view.CoreWebView2;
        var loaded = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        void Completed(CoreWebView2 sender, CoreWebView2NavigationCompletedEventArgs args)
        {
            if (args.IsSuccess) loaded.TrySetResult();
            else loaded.TrySetException(new InvalidDataException("Reference document did not load."));
        }
        core.NavigationCompleted += Completed;
        try
        {
            core.NavigateToString("<!doctype html><html lang='en'><title>Reference</title><body></body></html>");
            await loaded.Task.WaitAsync(TimeSpan.FromSeconds(15));
        }
        finally { core.NavigationCompleted -= Completed; }
        if (await core.ExecuteScriptAsync("document.title === 'Reference' && document.body.childElementCount === 0") != "true")
            throw new InvalidDataException("Unexpected reference document.");
        await Until(() => view.ActualWidth > 0 && view.ActualHeight > 0);
        Console.Error.WriteLine("Axe.Windows reference (empty WebView2, before app navigation).");
        reference = await Scan(view);
    }

    static async Task<AxeReport> Scan(WebView2 view)
    {
        if (view is not { ActualWidth: > 0, ActualHeight: > 0, Visibility: Visibility.Visible, Opacity: > 0 })
            throw new InvalidDataException("Missing WebView2 bounds.");
        var executable = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "audit", "Audit.exe"));
        using var audit = Process.Start(new ProcessStartInfo(executable)
        {
            UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true,
            ArgumentList = { Environment.ProcessId.ToString() }
        }) ?? throw new InvalidOperationException();
        var result = audit.StandardOutput.ReadToEndAsync();
        var report = audit.StandardError.ReadToEndAsync();
        await audit.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(60));
        Console.Error.WriteLine(await report);
        if (audit.ExitCode is not (0 or 1)) throw new InvalidDataException("Axe.Windows could not inspect the fixture.");
        var scan = JsonSerializer.Deserialize<AxeReport>(await result);
        if (scan == null || (scan.Errors != 0) != (audit.ExitCode == 1))
            throw new InvalidDataException("Missing or inconsistent Axe.Windows result.");
        return scan;
    }

    async Task<bool> Audit()
    {
        var heading = sidebar.MenuItems.OfType<NavigationViewItemHeader>().FirstOrDefault(h => h.Content is string words && words.StartsWith("Needs you"));
        bool missing = heading == null || SectionText(heading) is not
            { Text: "Needs you  1", ActualWidth: > 0, ActualHeight: > 0, Visibility: Visibility.Visible, Opacity: > 0 };
        if (missing) Console.Error.WriteLine("The Needs you header was not drawn.");
        var scan = await Scan(browser!);
        var matched = reference != null && scan.Matches(reference);
        if (matched)
            Console.Error.WriteLine($"Axe.Windows found no app failures. {scan.Errors} runtime bounds findings also occur on the empty WebView2.");
        else Console.Error.WriteLine("Axe.Windows found a failure or an unverified browser provider.");
        try { await AuditDocument(); }
        catch (Exception error)
        {
            // Keep the remaining scenes available for review and still fail the run.
            Console.Error.WriteLine($"WebView2 accessibility check failed ({error.GetType().Name}, 0x{error.HResult:X8}).");
            return true;
        }
        return missing || !matched;
    }

    async Task OpenGarden()
    {
        var watch = Stopwatch.StartNew();
        await Until(() => chats?.Sections.SelectMany(s => s.Rows).Any(r => r.Title == "Garden planner") == true);
        var garden = chats!.Sections.SelectMany(s => s.Rows).Single(r => r.Title == "Garden planner");
        var row = sidebar.MenuItems.OfType<NavigationViewItem>().Single(i => Equals(i.Tag, garden.Act));
        if (row.Tag is not string act) throw new InvalidDataException();
        InvokeRow(act);
        stage = 13;
        await Until(() => chrome?.Screen is { Id: "room", Title: "Garden planner", Modal: false });
        await WaitFor("""!!document.querySelector('textarea[aria-label="Message"]')""");
        Console.Error.WriteLine($"Chat opened in {watch.ElapsedMilliseconds} ms.");
    }

    // Wait for the real page to ask, then connect. This exercises replay and
    // withdrawal even if the note was published before this app started listening.
    async Task ApprovalFromNotification()
    {
        if (session?.Machines.Single() is not { } machine || machine.Url != Hubs.Origin(TestHub))
            throw new InvalidDataException();
        string? room = chats!.Sections.SelectMany(s => s.Rows).Single(r => r.Title == "Garden planner").Room;
        if (!Destination.Id(room)) throw new InvalidDataException();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        var notices = new PresentedNotices();
        var incoming = new TaskCompletionSource<Presented>(TaskCreationOptions.RunContinuationsAsynchronously);
        var withdrawn = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var showing = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var listener = NotificationStream.ListenAsync(machine, e =>
        {
            if (e.Note is { Actionable: true } note && note.Room == room)
            {
                incoming.TrySetResult(notices.Add(machine, note));
                return showing.Task.WaitAsync(timeout.Token);
            }
            if (e.T == "withdraw" && incoming.Task.IsCompletedSuccessfully && e.Tag == incoming.Task.Result.Notice.Tag)
            {
                notices.Withdraw(machine.Url, e.Tag!);
                withdrawn.TrySetResult();
            }
            return Task.FromResult(false);
        }, timeout.Token);
        AppNotificationManager? manager = null;
        bool registered = false;
        string? tag = null;
        try
        {
            var item = await incoming.Task.WaitAsync(timeout.Token);
            var toast = Notifications.Build(item);
            var openOnly = Notifications.Build(item with
            {
                Notice = item.Notice with { Approval = null, Request = true, Reply = true }
            });
            if (openOnly.Tag != item.Tag || openOnly.Group != Presented.ApprovalGroup(machine) ||
                XDocument.Parse(openOnly.Payload).Descendants().Any(node => node.Name.LocalName is "action" or "input"))
                throw new InvalidDataException("An open-only request needs a history group and no buttons or reply box.");
            Console.Error.WriteLine("Verified the Windows open-only request payload and history group.");
            var approve = XDocument.Parse(toast.Payload).Descendants("action").Single(a => a.Attribute("content")?.Value == "Approve");
            // AppNotificationButton joins arguments with semicolons, in map
            // order. The opaque ASCII values here need no unescaping.
            var arguments = approve.Attribute("arguments")!.Value.Split(';')
                .Select(pair => pair.Split('=', 2))
                .ToDictionary(pair => pair[0], pair => pair[1], StringComparer.Ordinal);
            if (arguments.Count != 5 || arguments.GetValueOrDefault("id") != item.Key ||
                arguments.GetValueOrDefault("home") != "1" ||
                arguments.GetValueOrDefault("room") != room || arguments.GetValueOrDefault("source") != item.RouteKey ||
                arguments.GetValueOrDefault("action") != "approve" || toast.Tag != item.Tag)
                throw new InvalidDataException("Approve did not carry the expected one-use key, action and tag.");
            tag = item.Tag;
            // Headless runners may have no notification service. Still test
            // the actual Windows button payload, and report this separately.
            bool accepted = false;
            try
            {
                if (!AppNotificationManager.IsSupported()) throw new NotSupportedException();
                manager = AppNotificationManager.Default;
                manager.Register();
                registered = true;
                if (manager.Setting == AppNotificationSetting.Enabled)
                {
                    toast.SuppressDisplay = true;
                    manager.Show(toast);
                    accepted = toast.Id != 0;
                }
            }
            catch (Exception e) { Console.Error.WriteLine($"Notification Center unavailable (0x{e.HResult:X8})."); }
            showing.SetResult(accepted);
            Console.Error.WriteLine(accepted ? "Windows accepted the fixture toast." :
                "Notification Center unavailable. Only the Windows toast payload and hub action will be checked.");
            if (notices.Take(item.Key, "approve", false) != null ||
                notices.Take(arguments["id"], arguments["action"], true) != item)
                throw new InvalidDataException();
            await item.Notice.AnswerAsync(machine, "approve", null, true, timeout.Token);
            await withdrawn.Task.WaitAsync(timeout.Token);
            if (notices.Take(item.Key, "approve", true) != null) throw new InvalidDataException();
            if (accepted)
            {
                await manager!.RemoveByTagAsync(item.Tag);
                if ((await manager.GetAllAsync()).Any(n => n.Tag == item.Tag)) throw new InvalidDataException();
                tag = null;
            }
            Console.Error.WriteLine("Approved the replayed request once and received its withdrawal.");
        }
        finally
        {
            timeout.Cancel();
            try { await listener; } catch (OperationCanceledException) { }
            if (registered)
            {
                if (tag != null) await manager!.RemoveByTagAsync(tag);
                manager!.UnregisterAll();
            }
        }
    }

    async Task ApprovalAndDraft()
    {
        for (int attempt = 0; attempt < 150 && stage < 16; ++attempt)
        {
            await Task.Delay(200);
            var result = await Evaluate(Drive);
            if (result == "0") continue;
            if (result != (stage - 12).ToString()) throw new InvalidDataException();
            stage++;
        }
        if (stage != 16) throw new InvalidDataException();
        await ApprovalFromNotification();
        await WaitFor(ExactlyOnce);
        stage = 18;
        await Evaluate("location.hash = '#/settings/device'");
        await WaitFor("""!!document.querySelector('[data-theme-tile="paper"]')""");
        await Evaluate("""document.querySelector('[data-theme-tile="paper"]').click()""");
        await WaitFor("document.documentElement.dataset.theme === 'paper'");
        await OpenGarden();
        stage = 19;
        await Evaluate("""
            (() => {
              const editor = document.querySelector('textarea[aria-label="Message"]');
              Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, 'Plant basil indoors');
              editor.dispatchEvent(new Event('input', {bubbles: true}));
            })()
            """);
        await WaitFor("""
            Object.keys(localStorage).some(k => k.startsWith('crosstalk.draft.') && localStorage.getItem(k) === 'Plant basil indoors')
            """);
        await Task.Delay(600);
    }

    async Task CheckProfile(Session saved)
    {
        stage = 20;
        await WaitFor("""
            document.documentElement.dataset.theme === 'paper' &&
            document.querySelector('textarea[aria-label="Message"]')?.value === 'Plant basil indoors' &&
            !('crosstalkNativeSession' in window) && !localStorage.getItem('crosstalk.machines.v1') &&
            !localStorage.getItem('crosstalk.conn.v1')
            """);
        stage = 23;
        var garden = chats!.Sections.SelectMany(s => s.Rows).Single(r => r.Title == "Garden planner");
        if (garden.Machine != "" || !Destination.Id(garden.Room)) throw new InvalidDataException();
        await Until(() => activeMachine == garden.Machine && activeRoom == garden.Room);
        var source = saved.Machines.Single(m => m.Key == garden.Machine);
        var backup = replyStore.Keep(source, garden.Room, "Trim the basil");
        RequestDraft(backup);
        // Simulate the original document disappearing before the callback.
        // The real page still receives the offer and saves it.
        receipts.Clear();
        await WaitFor("""
            document.querySelector('textarea[aria-label="Message"]')?.value.split('Trim the basil').length === 2 &&
            !Array.from(document.querySelectorAll('.msg.human')).some(m => m.innerText.includes('Trim the basil'))
            """);
        RequestDraft(replyStore.Read().Single());
        await Until(() => replyStore.Read().Length == 0);
        Console.Error.WriteLine("The page acknowledged the recovered draft after a lost receipt.");
        await CheckCancelledSave(source);
        var path = Path.Combine(Path.GetTempPath(), "Watering.txt");
        await File.WriteAllTextAsync(path, "Basil needs water.");
        var shared = await StorageFile.GetFileFromPathAsync(path);
        await AppendDraft(saved, new DraftTarget(garden.Title, garden.Room!, garden.Machine!, garden.Selected), "Water lightly", [shared], operations.Token);
        await Until(() => replyStore.Read().Length == 0);
        await WaitFor("""
            document.querySelector('textarea[aria-label="Message"]')?.value.includes('Plant basil indoors') &&
            document.querySelector('textarea[aria-label="Message"]')?.value.split('Trim the basil').length === 2 &&
            document.querySelector('textarea[aria-label="Message"]')?.value.split('Water lightly').length === 2 &&
            !Array.from(document.querySelectorAll('.msg.human')).some(m => m.innerText.includes('Water lightly'))
            """);
        await WaitFor("""document.querySelectorAll('[aria-label="Attachments"] .upload-status.done').length === 1""");
        await Evaluate("window.attachmentCheck = true");
        RefreshNotificationPreference();
        await Task.Delay(650);
        if (await Evaluate("""window.attachmentCheck && !!document.querySelector('[aria-label="Remove Watering.txt"]')""") != "true")
            throw new InvalidDataException("Refreshing notification preferences replaced the document.");
        await Evaluate("""document.querySelector('[aria-label="Remove Watering.txt"]').click()""");
        stage = 24;
        await Folder();
        stage = 25;
        await Restart();
        stage = 26;
        await CheckExpiry(saved);
        stage = 21;
        await Evaluate("window.crosstalkNative.post(JSON.stringify({t: 'session', machines: []}))");
        await Until(() => PairingShown && store.Restore() == null && replyStore.Read().Length == 0);
        stage = 22;
        // Reopen the very same profile without the fresh-pairing cleanup and inspect it.
        await Connect(saved);
        await Until(() => ready && chats != null);
        await WaitFor("""
            !localStorage.getItem('crosstalk.theme.v1') &&
            !Object.keys(localStorage).some(k => k.startsWith('crosstalk.draft.')) &&
            !localStorage.getItem('crosstalk.machines.v1') && !localStorage.getItem('crosstalk.conn.v1')
            """);
    }

    async Task CheckCancelledSave(Machine source)
    {
        var folder = Directory.CreateTempSubdirectory("save-");
        try
        {
            var job = new Transfer(source, new Uri(TestHub, "/api/chats/garden/export.md"), "Herbs.md");
            string output = Path.Combine(folder.FullName, job.Name);
            foreach (bool exists in new[] { false, true })
            {
                if (exists) await File.WriteAllTextAsync(output, "Original");
                using var line = new ProgressLine(transfers, job.Name, new CancellationToken(canceled: true));
                try { await Download(job, output, line); throw new InvalidDataException(); }
                catch (OperationCanceledException) { }
                if (File.Exists(output) != exists || (exists && await File.ReadAllTextAsync(output) != "Original") ||
                    folder.GetFiles().Length != (exists ? 1 : 0)) throw new InvalidDataException();
            }
            Console.Error.WriteLine("Cancelled saves left no new or partial file and preserved an existing file.");
        }
        finally { folder.Delete(true); }
    }

    bool delayNavigation;
    async Task VerifySlowOpening(WebView2 original)
    {
        delayNavigation = false;
        await Until(() => waitingForPage && recovery != null);
        if (browser != original || !watchdog.IsEnabled || watchdog.Interval != TimeSpan.FromSeconds(52))
            throw new InvalidDataException();
        Console.Error.WriteLine("The same WebView2 survived the eight-second recovery prompt.");
    }

    async Task CheckExpiry(Session saved)
    {
        // Add a second sign-in to the native store only. The page and listeners
        // must never send requests to an address outside this disposable hub.
        var peer = new Machine("https://shed.invalid", "Garden shed", "https://shed.invalid", "fictional", false);
        var linked = new Session([.. saved.Machines, peer]);
        computerNames[peer.Url] = "Garden shed";
        if (!store.Save(TestHub, linked)) throw new InvalidDataException();
        ChangeSession(linked);
        var draft = replyStore.Keep(peer, "garden", "Water the herbs");
        string frame = Sample("signed-out-by-home.json");
        var expiry = (Session)Bridge.Decode(frame)!;
        await Evaluate($"window.crosstalkNative.post({JsonSerializer.Serialize(frame)})");
        await Until(() => PairingShown);
        if (store.Restore()?.Machines.SequenceEqual(linked.Machines) != true || !replyStore.Contains(draft.Id) ||
            browserSlot.Children.OfType<ScrollViewer>().Single().Content is not StackPanel form ||
            !form.Children.OfType<Button>().Any(b => Equals(b.Content, "Open Garden shed")) ||
            !form.Children.OfType<TextBlock>().Any(t => t.Text == expiry.Ended) ||
            form.Children.OfType<TextBox>().First().Text != Hubs.Origin(TestHub))
            throw new InvalidDataException();
        // Use the original hub alone for the real document. Reopening after
        // repair must leave the same stored web draft and appearance intact.
        secrets.RefuseOnce = true;
        await Connect(saved, newPairing: true);
        if (browser != null || pairingAttempt != saved || recovery == null ||
            store.Restore()?.Machines.SequenceEqual(linked.Machines) != true) throw new InvalidDataException();
        delayNavigation = true;
        await Retry(restart: true);
        await Until(() => ready && chats != null && recovery == null);
        if (delayNavigation) throw new InvalidDataException();
        if (pairingAttempt != null || store.Restore()?.Machines.SequenceEqual(saved.Machines) != true)
            throw new InvalidDataException();
        Console.Error.WriteLine("A refused save recovered from the redeemed session without another code.");
        await WaitFor("""
            document.documentElement.dataset.theme === 'paper' &&
            Object.keys(localStorage).some(k => k.startsWith('crosstalk.draft.') && localStorage.getItem(k).includes('Water lightly'))
            """);
        if (!replyStore.Contains(draft.Id)) throw new InvalidDataException();
        Console.Error.WriteLine("Remote expiry kept both sign-ins, reason, address, draft backup, page draft and appearance.");
    }

    async Task Folder()
    {
        // Give Chromium a real directory through the webkitdirectory control.
        // CDP bypasses only the Windows picker, preserving the page's walk,
        // filtering, archive creation, upload and hub file-count check.
        var folder = Directory.CreateDirectory(Path.Combine(Path.GetTempPath(), "Planting"));
        Directory.CreateDirectory(Path.Combine(folder.FullName, "Herbs"));
        Directory.CreateDirectory(Path.Combine(folder.FullName, "node_modules"));
        await File.WriteAllTextAsync(Path.Combine(folder.FullName, "notes.txt"), "Calendar");
        await File.WriteAllTextAsync(Path.Combine(folder.FullName, "Herbs", "Basil.txt"), "April");
        await File.WriteAllTextAsync(Path.Combine(folder.FullName, "node_modules", "ignored.txt"), "Skip");
        var core = browser!.CoreWebView2;
        async Task<JsonElement> Call(string method, object arg) => JsonSerializer.Deserialize<JsonElement>(
            await core.CallDevToolsProtocolMethodAsync(method, JsonSerializer.Serialize(arg)));
        int root = (await Call("DOM.getDocument", new { depth = 0 })).GetProperty("root").GetProperty("nodeId").GetInt32();
        int input = (await Call("DOM.querySelector", new { nodeId = root, selector = "input[webkitdirectory]" })).GetProperty("nodeId").GetInt32();
        await Call("DOM.setFileInputFiles", new { nodeId = input, files = new[] { folder.FullName } });
        await WaitFor("""
            !!document.querySelector('[aria-label="Attached folders"] .upload-status.done') &&
            document.querySelector('[aria-label="Attached folders"]').innerText.includes("2 files") &&
            document.querySelector('[aria-label="Attached folders"]').innerText.includes("without node_modules")
            """);
        await Evaluate("""document.querySelector('[aria-label="Remove folder Planting"]').click()""");
        await WaitFor("""!document.querySelector('[aria-label="Attached folders"], [aria-label="Attachments"]')""");
        Console.Error.WriteLine("Shared file, text and folder reached the draft without sending a message.");
    }

    const string ExactlyOnce = """
        [...document.querySelectorAll('.msg.human')].length === 1 &&
        document.querySelector('.msg.human').innerText.includes('ASK_RUN:make') &&
        [...document.querySelectorAll('.msg.agent')].filter(m => m.innerText.includes('Decision: accept')).length === 1
        """;

    async Task Restart()
    {
        await WaitFor("""Object.keys(localStorage).some(k => k.startsWith('crosstalk.draft.') && localStorage.getItem(k).includes('Water lightly'))""");
        await Evaluate("window.beforeTestRestart = true");
        using var restart = await Hubs.Client.PostAsync("http://127.0.0.1:8452/api/test/restart", null);
        if (restart.StatusCode != System.Net.HttpStatusCode.Accepted) throw new InvalidDataException();
        await Until(() => reconnect.IsOpen);
        await Until(() => !reconnect.IsOpen && ready && chrome?.Screen.Id == "room");
        for (int i = 0; i < 180; i++)
        {
            await Task.Delay(200);
            if (!ready || chrome?.Screen.Id != "room" || reconnect.IsOpen) continue;
            try
            {
                if (await Evaluate("""
                    !window.beforeTestRestart && document.documentElement.dataset.nativeRevision === '2' &&
                    document.documentElement.dataset.theme === 'paper' &&
                    document.querySelector('textarea[aria-label="Message"]')?.value.includes('Plant basil indoors') &&
                    document.querySelector('textarea[aria-label="Message"]')?.value.includes('Water lightly')
                    """) == "true")
                {
                    await WaitFor(ExactlyOnce);
                    Console.Error.WriteLine("The hub went offline and the replacement document restored the draft without duplicate sends.");
                    return;
                }
            }
            catch (Exception) when (!ready) { /* The replacement page is still loading. */ }
        }
        throw new TimeoutException();
    }

    const string Drive = """
        (() => {
          if (location.origin !== 'http://127.0.0.1:8451' || location.pathname !== '/' || location.search ||
              'crosstalkNativeSession' in window || localStorage.getItem('crosstalk.machines.v1') ||
              localStorage.getItem('crosstalk.conn.v1')) return -1;
          const form = document.querySelector('textarea[aria-label="Message"]');
          const pending = document.querySelectorAll('.approval:not(.done)');
          if (!window.fixtureDraft) {
            if (!form || form.disabled) return 0;
            if (form.value || pending.length || document.querySelector('.msg.agent')) return -1;
            window.fixtureDraft = true;
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(form, 'ASK_RUN:make');
            form.dispatchEvent(new Event('input', { bubbles: true }));
            return 1;
          }
          if (!window.fixtureSent) {
            const send = document.querySelector('button[aria-label="Send"]:enabled');
            if (!send || form?.value !== 'ASK_RUN:make') return 0;
            window.fixtureSent = true;
            send.click();
            return 2;
          }
          if (!window.fixtureApproved) {
            if (!pending.length) return 0;
            const card = pending[0];
            const approve = card.querySelector('.a-actions button.primary:enabled');
            // The card fades in. One that never gets there ends the wait.
            if (pending.length !== 1 || !card.innerText.includes('wants to run a command') ||
                card.querySelector(':scope > .small')?.textContent.trim() !== 'make' ||
                approve?.textContent.trim() !== 'Approve') return 0;
            window.fixtureApproved = true;
            return 3;
          }
          return [...document.querySelectorAll('.msg.agent')].some(m => m.innerText.includes('Decision: accept')) ? 4 : 0;
        })()
        """;
}
