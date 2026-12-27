using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using Microsoft.Web.WebView2.Core;
using Windows.ApplicationModel.DataTransfer;
using Windows.Data.Pdf;
using Windows.Media.Core;
using Windows.Storage;
using Microsoft.Windows.Storage.Pickers;
using Windows.Storage.Streams;
using Windows.System;
using WinRT;
using WinRT.Interop;

namespace Crosstalk;

internal sealed partial class Shell
{
    nint Handle => WindowNative.GetWindowHandle(this);
    readonly SemaphoreSlim dialogs = new(1, 1);
    CancellationTokenSource operations = new();

    ContentDialog Dialog(string heading, object contents, string? primary = null, string close = "Close") => new()
    {
        XamlRoot = root.XamlRoot, Title = heading, Content = contents,
        PrimaryButtonText = primary ?? "", CloseButtonText = close, RequestedTheme = root.ActualTheme
    };

    static bool IdentifyPrimary(DependencyObject parent, string id)
    {
        if (parent is Button { Name: "PrimaryButton" } button)
        {
            AutomationProperties.SetAutomationId(button, id);
            return true;
        }
        for (int i = 0; i < VisualTreeHelper.GetChildrenCount(parent); i++)
            if (IdentifyPrimary(VisualTreeHelper.GetChild(parent, i), id)) return true;
        return false;
    }

    async Task<bool> Ask(string heading, object contents, string? confirm = null, string? primaryId = null)
    {
        await dialogs.WaitAsync();
        try
        {
            // A transfer can finish after the primary window goes to the tray.
            // Surface its error, but never silently confirm a hidden prompt.
            if (started && isDesktop && confirm == null && Desktop.Primary(this) && !AppWindow.IsVisible) Desktop.Show();
            if (root.XamlRoot == null || !AppWindow.IsVisible) return false;
            var dialog = Dialog(heading, contents, confirm, confirm == null ? "Close" : "Cancel");
            if (primaryId != null) dialog.Opened += (_, _) => IdentifyPrimary(dialog, primaryId);
            return await dialog.ShowAsync() == ContentDialogResult.Primary;
        }
        catch (Exception error) { Diagnostics.Failure(error); return false; }
        finally { dialogs.Release(); }
    }

    void ConfigureFiles(WebView2 view, CoreWebView2 core)
    {
        bool microphone = false;
        core.PermissionRequested += async (_, args) =>
        {
            using var hold = args.GetDeferral();
            args.State = CoreWebView2PermissionState.Deny;
            args.SavesInProfile = false;
            if (view != browser || origin == null || !Hubs.OnApplication(origin, core.Source) ||
                !Hubs.OnApplication(origin, args.Uri) || !active) return;
            var resource = args.PermissionKind switch
            {
                CoreWebView2PermissionKind.Microphone => "microphone",
                CoreWebView2PermissionKind.Camera => "camera",
                CoreWebView2PermissionKind.ClipboardRead when args.IsUserInitiated => "clipboard",
                _ => null
            };
            if (resource == null) return;
            var mic = resource == "microphone";
            if ((mic && microphone || await Ask($"Allow {resource} access?", $"Allow {origin.Authority} to use your {resource} " +
                (mic ? "while this conversation window is open?" : "this time?"), mic ? "Allow in this window" : "Allow once"))
                && view == browser && active && origin != null && Hubs.OnApplication(origin, core.Source))
            {
                if (mic) microphone = true;
                args.State = CoreWebView2PermissionState.Allow;
            }
        };
        core.DownloadStarting += async (_, args) =>
        {
            using var hold = args.GetDeferral();
            args.Cancel = true;
            // Browser-generated exports have no hub URL. The destination still belongs to the user.
            if (origin == null || view != browser || !active || !Hubs.OnApplication(origin, core.Source) ||
                !args.DownloadOperation.Uri.StartsWith("blob:" + Hubs.Origin(origin) + "/", StringComparison.Ordinal)) return;
            try
            {
                var file = await PickDestination(Transfer.SafeName(Path.GetFileName(args.ResultFilePath)));
                if (file == null || browser != view) return;
                args.ResultFilePath = file;
                args.Cancel = false;
            }
            catch { await Ask("Couldn't save the file", "Choose a different folder and try again."); }
        };
    }

    // The Windows App SDK picker returns a path. The old StorageFile picker
    // created a placeholder before an attempt to download could be cancelled.
    async Task<string?> PickDestination(string name)
    {
        var picker = new FileSavePicker(AppWindow.Id) { SuggestedFileName = name, ShowOverwritePrompt = true };
        string ext = Path.GetExtension(name);
        if (ext.Length is >= 2 and <= 20 && ext[1..].All(char.IsAsciiLetterOrDigit))
            picker.FileTypeChoices.Add("File", new List<string> { ext });
        return (await picker.PickSaveFileAsync())?.Path;
    }

    async Task Save(Transfer job, CancellationToken cancel, bool launch = false)
    {
        var file = await PickDestination(job.Name);
        if (file == null || cancel.IsCancellationRequested) return;
        using (var line = new ProgressLine(transfers, "Saving " + job.Name, cancel))
            await Download(job, file, line);
        if (launch && job.CanPreview && !cancel.IsCancellationRequested &&
            Path.GetExtension(file).Equals(Path.GetExtension(job.Name), StringComparison.OrdinalIgnoreCase) &&
            !await Launcher.LaunchFileAsync(await StorageFile.GetFileFromPathAsync(file)))
            await Ask("File saved", "No app could open the file. Choose another app in File Explorer.");
    }

    async Task FileAction(Link link)
    {
        if (session is not { } saved || !active || dialogs.CurrentCount == 0) return;
        var cancel = operations.Token;
        try
        {
            if (link.T == "share" && Destination.ChatLink(saved, link.Url) is { } channel)
            {
                Share(link.Name ?? "Chat link", package => package.SetWebLink(channel));
                return;
            }
            if (Transfer.Resolve(saved, link) is not { } job)
            {
                await Ask("Can't open this file", "Open it from the chat on the paired machine and try again.");
                return;
            }
            if (link.T == "save") { await Save(job, cancel); return; }
            if (link.T == "preview" && !job.CanPreview)
            {
                if (await Ask("No preview available", job.Name, "Save as")) await Save(job, cancel);
                return;
            }

            if (link.T == "share")
            {
                var directory = Directory.CreateDirectory(Path.Combine(SharedFiles, Guid.NewGuid().ToString("N")));
                var path = Path.Combine(directory.FullName, job.Name);
                using (var line = new ProgressLine(transfers, "Preparing " + job.Name, cancel))
                    await Download(job, path, line);
                var file = await StorageFile.GetFileFromPathAsync(path);
                if (!cancel.IsCancellationRequested) Share(job.Name, package => package.SetStorageItems(new IStorageItem[] { file }, true));
                return;
            }
            using var data = new MemoryStream();
            using (var line = new ProgressLine(transfers, "Opening " + job.Name, cancel))
                await job.CopyToAsync(data, line.Token, 64 * 1024 * 1024, line.Reporter);
            cancel.ThrowIfCancellationRequested();
            data.Position = 0;
            await PreviewFile(job, data, cancel);
        }
        catch (OperationCanceledException) { /* Closed window, sign-out, or explicit cancellation. */ }
        catch (TimeoutException) { await Ask("Download paused", "No data arrived for a minute. Check the connection and try again."); }
        catch (NotSupportedException)
        {
            await Ask("Couldn't save the file", "Choose a local Windows folder that keeps the file’s download warning.");
        }
        catch (InvalidDataException)
        {
            await Ask("No preview available", "Preview supports files up to 64 MB, or 2 MB for text. Choose Save as for a larger file.");
        }
        catch (HttpRequestException failure)
        {
            string reason = (int?)failure.StatusCode switch
            {
                403 or 404 or 410 => "This file isn't on the computer any more, or can't be opened.",
                502 or 503 => "Crosstalk isn't running on this computer.",
                int status => $"The computer returned HTTP {status}. Try again from the chat.",
                _ => "Check the connection to the computer that holds the file."
            };
            await Ask("Couldn't download the file", reason);
        }
        catch (IOException) { await Ask("Couldn't save the file", "Check the folder and available disk space, then try again."); }
        catch
        {
            if (!cancel.IsCancellationRequested) await Ask("Couldn't open the file", "This format may be unsupported. Choose Save as to keep a copy.");
        }
    }

    async Task PreviewFile(Transfer job, MemoryStream data, CancellationToken cancel)
    {
        using var stream = data.AsRandomAccessStream();
        var ext = Path.GetExtension(job.Name).ToLowerInvariant();
        FrameworkElement viewer;
        if (ext is ".txt" or ".md")
        {
            if (data.Length > 2 * 1024 * 1024) throw new InvalidDataException();
            viewer = new ScrollViewer { Content = new TextBlock
            {
                Text = System.Text.Encoding.UTF8.GetString(data.GetBuffer(), 0, (int)data.Length),
                IsTextSelectionEnabled = true, TextWrapping = TextWrapping.Wrap
            } };
        }
        else if (ext is ".mp4" or ".mp3" or ".wav" or ".webm" or ".mov")
        {
            var type = ext switch { ".mp3" => "audio/mpeg", ".wav" => "audio/wav", ".mov" => "video/quicktime", _ => "video/" + ext[1..] };
            viewer = new MediaPlayerElement { AreTransportControlsEnabled = true, Source = MediaSource.CreateFromStream(stream, type), Height = 300 };
        }
        else
        {
            var bitmap = new BitmapImage { DecodePixelWidth = 1024 };
            if (ext == ".pdf")
            {
                var pdf = await PdfDocument.LoadFromStreamAsync(stream);
                using var first = pdf.GetPage(0);
                using var page = new InMemoryRandomAccessStream();
                await first.RenderToStreamAsync(page, new PdfPageRenderOptions { DestinationWidth = 1024 });
                page.Seek(0);
                await bitmap.SetSourceAsync(page);
            }
            else await bitmap.SetSourceAsync(stream);
            viewer = new Image { Source = bitmap };
        }
        viewer.MaxHeight = 440;
        await dialogs.WaitAsync(cancel);
        ContentDialogResult choice;
        try
        {
            var dialog = Dialog(ext == ".pdf" ? job.Name + " · First page" : job.Name, viewer, "Save as");
            dialog.SecondaryButtonText = "Save and open";
            choice = await dialog.ShowAsync();
        }
        finally
        {
            if (viewer is MediaPlayerElement media) { media.MediaPlayer?.Pause(); media.Source = null; }
            dialogs.Release();
        }
        if (choice != ContentDialogResult.None) await Save(job, cancel, choice == ContentDialogResult.Secondary);
    }

    [ComImport, Guid("3A3DCD6C-3EAB-43DC-BCDE-45671CE800C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShareWindow
    {
        IntPtr GetForWindow(IntPtr hwnd, in Guid iid);
        void ShowShareUIForWindow(IntPtr hwnd);
    }

    DataTransferManager? sharing;
    Action<DataPackage>? shareData;
    string shareTitle = "";
    void Share(string name, Action<DataPackage> populate)
    {
        var factory = DataTransferManager.As<IShareWindow>();
        if (sharing == null)
        {
            Guid iid = new("A5CAEE9B-8708-49D1-8D36-67D25A8DA00C");
            var pointer = factory.GetForWindow(Handle, iid);
            try { sharing = MarshalInterface<DataTransferManager>.FromAbi(pointer); }
            finally { Marshal.Release(pointer); }
            sharing.DataRequested += OnShare;
        }
        shareTitle = name;
        shareData = populate;
        factory.ShowShareUIForWindow(Handle);
    }

    void OnShare(DataTransferManager sender, DataRequestedEventArgs args)
    {
        var populate = shareData;
        shareData = null;
        if (populate == null || session == null) { args.Request.FailWithDisplayText("Open the chat and share again."); return; }
        args.Request.Data.Properties.Title = shareTitle;
        populate(args.Request.Data);
    }

    DesktopDrop? desktopDrop;

    bool CanDrop => ready && session != null && PaneOpen && !webOnly && chrome?.Screen.Modal != true &&
        dialogs.CurrentCount > 0 && AppWindow.IsVisible;

    bool OverPane(int x, int y)
    {
        if (!CanDrop || root.XamlRoot is not { } host || !paneHost.IsLoaded) return false;
        var box = paneHost.TransformToVisual(root).TransformBounds(
            new Windows.Foundation.Rect(0, 0, paneHost.ActualWidth, paneHost.ActualHeight));
        double scale = host.RasterizationScale;
        // XAML reports logical bounds. OLE points start at the physical left.
        double left = root.FlowDirection == FlowDirection.RightToLeft ? root.ActualWidth - box.Right : box.X;
        return x >= left * scale && x < (left + box.Width) * scale &&
            y >= box.Y * scale && y < (box.Y + box.Height) * scale;
    }

    void ConfigureDrop(UIElement target)
    {
        if (target == sidebar)
        {
            desktopDrop = DesktopDrop.AttachIfElevated(Handle, OverPane, offer =>
            {
                var input = offer == null ? null : new DraftInput([], offer.Text, false,
                    offer.Paths.Length == 0 ? null : offer.Paths);
                QueueDrop(input, session, operations.Token);
            });
            if (desktopDrop is { } targetWindow)
            {
                Closed += (_, _) => targetWindow.Dispose();
                AutomationProperties.SetHelpText(sidebar,
                    "Windows limits drops into administrator windows. Open Crosstalk normally to drop from File Explorer.");
            }
        }
        if (desktopDrop != null) return;
        // Every row and presenter can be hit. Let the pane handle the routed
        // event once, even when a nested WinUI control marked it handled.
        target.AllowDrop = true;
        if (target != sidebar) return;
        DragEventHandler preview = (_, e) => AcceptDrop(e);
        target.AddHandler(UIElement.DragEnterEvent, preview, true);
        target.AddHandler(UIElement.DragOverEvent, preview, true);
        target.AddHandler(UIElement.DropEvent, new DragEventHandler(ReceiveDrop), true);
    }

    bool AcceptDrop(DragEventArgs e)
    {
        if (!CanDrop) return false;
        try
        {
            // Query files first. An external OLE provider may disappear or
            // fail format negotiation while the pointer is over the pane.
            if (!(e.DataView.Contains(StandardDataFormats.StorageItems) || e.DataView.Contains(StandardDataFormats.Text)))
                return false;
        }
        catch (COMException) { return false; }
        e.AcceptedOperation = DataPackageOperation.Copy;
        e.Handled = true;
        return true;
    }

    sealed record DraftInput(StorageFile[] Files, string Text, bool HasFolder, string[]? LocalPaths = null);

    static async Task<DraftInput> ReadDraft(DataPackageView package)
    {
        var items = package.Contains(StandardDataFormats.StorageItems)
            ? await package.GetStorageItemsAsync() : Array.Empty<IStorageItem>();
        var files = items.OfType<StorageFile>().ToArray();
        var text = files.Length == 0 && package.Contains(StandardDataFormats.Text) ? await package.GetTextAsync() : "";
        return new(files, text, items.Any(item => item.IsOfType(StorageItemTypes.Folder)));
    }

    async void ReceiveDrop(object sender, DragEventArgs e)
    {
        if (!AcceptDrop(e)) return;
        var saved = session;
        var cancel = operations.Token;
        DraftInput? input = null;
        var deferral = e.GetDeferral();
        try { input = await ReadDraft(e.DataView).WaitAsync(TimeSpan.FromSeconds(20), cancel); }
        catch { e.AcceptedOperation = DataPackageOperation.None; }
        finally { deferral.Complete(); }
        QueueDrop(input, saved, cancel);
    }

    void QueueDrop(DraftInput? input, Session? saved, CancellationToken cancel)
    {
        // Release the external OLE source before showing UI or doing a
        // network transfer. Each successful drop produces exactly one dialog.
        DispatcherQueue.TryEnqueue(async () =>
        {
            if (cancel.IsCancellationRequested || !CanDrop || session != saved) return;
            Desktop.FocusDrop(this);
            if (input == null) await Ask("Couldn't read the drop", "Choose up to 20 files stored on this PC and try again.");
            else await ImportDraft(dropped: input);
        });
    }

    Task FolderInstructions() => Ask("Add a folder in the chat",
        "Open the chat and drop the folder onto the conversation. Or choose +, then A folder. This keeps the folder structure intact.");

    async Task ImportDraft(DataPackageView? package = null, DraftInput? dropped = null)
    {
        if (!ready || session is not { } saved || (package == null && dropped == null && !active)) return;
        var cancel = operations.Token;
        try
        {
            if (package == null && dropped == null)
            {
                if (!await Ask("Paste into a chat?", "Read text or files from your clipboard and choose the chat for your draft.", "Read clipboard")) return;
                package = Clipboard.GetContent();
            }
            var (files, text, hasFolder, paths) = dropped ?? await ReadDraft(package!);
            var names = paths ?? files.Select(file => file.Name).ToArray();
            if (cancel.IsCancellationRequested || session != saved) return;
            // Never silently discard a folder inside an otherwise valid selection.
            if (hasFolder) { await FolderInstructions(); return; }
            var choices = webOnly || chats == null ? await ChatChoices(saved, cancel) :
                chats.Sections.SelectMany(s => s.Rows).Where(r => Destination.Id(r.Room) && r.Machine != null &&
                    saved.Machines.Any(m => m.Key == r.Machine)).Select(r => new DraftTarget(r.Title, r.Room!, r.Machine!, r.Selected)).ToList();
            if (cancel.IsCancellationRequested || !ready || session != saved) return;
            if (choices.Count == 0 && text.Length is > 0 and <= 100000 && names.Length == 0)
            {
                var machine = activeMachine;
                var room = activeRoom;
                var source = saved.Machines.Single(m => m.Key == machine);
                var title = room == null ? $"Add to the next chat on {Computer(source)}?" : $"Add to the open chat on {Computer(source)}?";
                if (await Ask(title, text[..Math.Min(text.Length, 400)], "Add text")
                    && !cancel.IsCancellationRequested && ready && session == saved && machine == activeMachine && room == activeRoom)
                {
                    ShareDraft(source, room, text, []);
                }
                return;
            }
            if (names.Length > 20 || text.Length > 100000 || (names.Length == 0 && text == "") || choices.Count == 0)
            {
                await Ask("Can't add this draft", "Open a chat, then paste text or drop up to 20 files.");
                return;
            }
            var target = new ComboBox { Header = "Chat and machine", HorizontalAlignment = HorizontalAlignment.Stretch };
            AutomationProperties.SetAutomationId(target, "DraftDestination");
            foreach (var chat in choices)
                target.Items.Add($"{chat.Title} · {Computer(saved.Machines.Single(m => m.Key == chat.Machine))}");
            // Keep the current destination available to assistive technology
            // even when the collapsed combo has not realized its list items.
            target.SelectionChanged += (_, _) =>
                AutomationProperties.SetItemStatus(target, target.SelectedItem?.ToString() ?? "");
            target.SelectedIndex = Math.Max(0, choices.FindIndex(r => r.Selected));
            var panel = new StackPanel { Spacing = 12 };
            panel.Children.Add(target);
            panel.Children.Add(new ScrollViewer { MaxHeight = 240, Content = new TextBlock
            {
                TextWrapping = TextWrapping.Wrap, Text = names.Length > 0
                    ? "Upload to this chat as a draft?\n" + string.Join("\n", names)
                    : text[..Math.Min(text.Length, 400)]
            } });
            if (!await Ask("Add to draft", panel, names.Length > 0 ? "Upload files" : "Add text",
                names.Length > 0 ? "DraftUpload" : "DraftAddText") || target.SelectedIndex < 0) return;
            if (cancel.IsCancellationRequested || !ready || session != saved) return;
            if (paths != null)
            {
                // A raw OLE offer contains names, not StorageFile objects.
                // Only resolve those local paths after explicit confirmation.
                if (paths.Any(Directory.Exists)) { await FolderInstructions(); return; }
                files = new StorageFile[paths.Length];
                for (int i = 0; i < paths.Length; i++)
                {
                    cancel.ThrowIfCancellationRequested();
                    files[i] = await StorageFile.GetFileFromPathAsync(paths[i]);
                }
            }
            await AppendDraft(saved, choices[target.SelectedIndex], text, files, cancel);
        }
        catch (OperationCanceledException) { }
        catch (TimeoutException) { await Ask("Upload stopped", "No data moved for a minute. Check the connection and try again."); }
        catch { if (!cancel.IsCancellationRequested) await Ask("Couldn't add the draft", "Check the files and connection, then try again."); }
    }

    sealed record DraftTarget(string Title, string Room, string Machine, bool Selected);

    // A theme can own its entire list. Resolve destinations from the same
    // authenticated state as the page, without requiring a list packet.
    async Task<List<DraftTarget>> ChatChoices(Session saved, CancellationToken cancel)
    {
        var choices = new List<DraftTarget>();
        foreach (var machine in saved.Machines)
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            timeout.CancelAfter(TimeSpan.FromSeconds(8));
            try
            {
                using var request = Requests.Authorized(machine, HttpMethod.Get, new Uri(machine.Url + "/api/state"));
                using var response = await Requests.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
                response.EnsureSuccessStatusCode();
                await response.Content.LoadIntoBufferAsync(8 * 1024 * 1024, timeout.Token);
                using var snapshot = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(timeout.Token));
                foreach (var room in snapshot.RootElement.GetProperty("rooms").EnumerateArray())
                {
                    if (room.TryGetProperty("archived", out var archived) && archived.ValueKind == JsonValueKind.True) continue;
                    string? id = room.GetProperty("id").GetString();
                    if (Destination.Id(id) && room.GetProperty("name").GetString() is { } title)
                        choices.Add(new(title, id!, machine.Key, false));
                }
            }
            catch (Exception) when (!cancel.IsCancellationRequested) { /* An offline machine does not hide the others. */ }
        }
        // The web theme has no native list. Match both keys after fetching
        // the rooms so a second computer's copy cannot become the default.
        int selected = choices.FindIndex(row => row.Room == activeRoom && row.Machine == activeMachine);
        if (selected >= 0) choices[selected] = choices[selected] with { Selected = true };
        return choices;
    }

    async Task AppendDraft(Session saved, DraftTarget row, string text, StorageFile[] files, CancellationToken cancel)
    {
        cancel.ThrowIfCancellationRequested();
        if (!Destination.Id(row.Room) || session?.Machines.SequenceEqual(saved.Machines) != true) throw new InvalidDataException();
        var machine = saved.Machines.Single(m => m.Key == row.Machine);
        var uploads = new List<DraftFile>();
        foreach (var file in files)
        {
            cancel.ThrowIfCancellationRequested();
            using var content = await file.OpenStreamForReadAsync();
            using var line = new ProgressLine(transfers, "Uploading " + file.Name, cancel);
            string url = await Transfer.UploadAsync(machine, row.Room!, file.Name, content, line.Token, line.Reporter);
            uploads.Add(new(file.Name, url));
        }
        cancel.ThrowIfCancellationRequested();
        if (session?.Machines.SequenceEqual(saved.Machines) != true) throw new InvalidDataException();
        ShareDraft(machine, row.Room, text, uploads.ToArray());
    }
}
