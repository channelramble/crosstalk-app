using System.Runtime.InteropServices;
using System.Text;
using Microsoft.UI.Dispatching;
using Microsoft.Windows.AppNotifications;
using Microsoft.Windows.AppNotifications.Builder;

namespace Crosstalk;

internal static class Notifications
{
    static readonly PresentedNotices visible = new();
    static CancellationTokenSource? lifetime;
    static DispatcherQueue? ui;
    static Session? listening;
    static AppNotificationManager Manager => AppNotificationManager.Default;
    static bool registered;
    static readonly HashSet<string> refused = new();
    static readonly Dictionary<string, NoteConnection> connections = new();
    static readonly HashSet<string> invoked = new();
    public static NotePermission Permission
    {
        get
        {
            if (!registered) return NotePermission.Unavailable;
            try
            {
                return Manager.Setting switch
                {
                    AppNotificationSetting.Enabled => NotePermission.Allowed,
                    AppNotificationSetting.DisabledForApplication or AppNotificationSetting.DisabledForUser => NotePermission.Disabled,
                    AppNotificationSetting.DisabledByGroupPolicy => NotePermission.Policy,
                    _ => NotePermission.Unavailable
                };
            }
            catch { return NotePermission.Unavailable; }
        }
    }
    public static bool Available => lifetime != null && Permission == NotePermission.Allowed;

    public static void Register(DispatcherQueue queue)
    {
        if (registered) return;
        ui = queue;
        try
        {
            if (!AppNotificationManager.IsSupported()) return;
            Manager.NotificationInvoked += Invoked;
            Manager.Register();
            registered = true;
        }
        catch
        {
            // The Windows worker or a managed PC can lack Notification Center.
            try { Manager.NotificationInvoked -= Invoked; } catch { }
        }
    }

    public static async void Start(Session session, DispatcherQueue queue, bool networkChanged = false)
    {
        if (Permission != NotePermission.Allowed)
        {
            if (lifetime != null) Stop();
            return;
        }
        if (!networkChanged && listening?.Machines.SequenceEqual(session.Machines) == true) return;
        bool reconnect = networkChanged && listening != null;
        connections.Clear();
        if (!reconnect && listening != null) Stop();
        lifetime?.Cancel();
        lifetime?.Dispose();
        lifetime = new();
        listening = session;
        var token = lifetime.Token;
        if (!reconnect)
        {
            try
            {
                foreach (var toast in await Manager.GetAllAsync())
                {
                    if (token.IsCancellationRequested) return;
                    visible.RememberHistory(toast.Group, toast.Tag);
                }
            }
            catch { /* Some desktop versions have no notification history. */ }
        }
        if (token.IsCancellationRequested) return;
        foreach (var machine in session.Machines)
        {
            if (refused.Contains(machine.Url)) continue;
            var connection = connections[machine.Url] = new NoteConnection();
            _ = Task.Run(() => Listen(machine, connection, token));
        }
    }

    static void Refused(Machine machine, CancellationToken token)
    {
        if (token.IsCancellationRequested || !refused.Add(machine.Url)) return;
        try
        {
            if (Manager.Setting == AppNotificationSetting.Enabled)
            {
                var notice = new AppNotificationBuilder().AddText("Crosstalk").AddText("Pair this computer again").BuildNotification();
                Manager.Show(notice);
                if (notice.Id != 0) return;
            }
        }
        catch { }
        Desktop.Failure("Pair this computer again");
    }

    static async Task Listen(Machine machine, NoteConnection connection, CancellationToken token)
    {
        try
        {
            HashSet<string>? replay = null;
            await NotificationStream.ListenAsync(machine, e =>
            {
                var received = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                if (ui?.TryEnqueue(() =>
                {
                    if (token.IsCancellationRequested) { received.TrySetResult(false); return; }
                    try
                    {
                        if (e.T == "ready") { connection.BeginReplay(); replay = new(); }
                        else if (e.T == "pong" && replay != null)
                        {
                            foreach (var expired in visible.Reconcile(machine, replay)) RemoveTag(expired);
                            replay = null;
                            connection.Reconciled();
                        }
                        else if (e.Note is { } note)
                        {
                            bool accepted = Present(machine, note);
                            if (accepted && note.IsDirectRequest) replay?.Add(Presented.TagOf(machine.Url, note.Tag));
                            received.TrySetResult(accepted);
                            return;
                        }
                        else if (e.T == "withdraw") Remove(machine, e.Tag!);
                        received.TrySetResult(true);
                    }
                    catch (Exception error) { Diagnostics.Failure(error); received.TrySetResult(false); }
                }) != true) received.TrySetResult(false);
                return received.Task.WaitAsync(token);
            }, token, () => ui?.TryEnqueue(() => Refused(machine, token)), connection.Disconnected);
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
        catch (Exception error) { Diagnostics.Failure(error); }
    }

    static bool Present(Machine machine, Notice note)
    {
        if (!Available) return false;
        if (note.From is { } from && connections.GetValueOrDefault(from.Url)?.Receiving == true)
            return true;
        if (visible.Showing(machine, note)) return true;
        // A replay can replace an old approval with an open-only version.
        // Revoke the old buttons and update Windows history without a sound.
        bool replacing = visible.KnownRequest(machine, note);
        var item = visible.Add(machine, note);
        try
        {
            var notification = Build(item);
            if (replacing) notification.SuppressDisplay = true;
            Manager.Show(notification);
            if (notification.Id != 0) return true;
        }
        catch { /* No receipt, so the hub's fallback can still deliver it. */ }
        if (replacing) Remove(machine, note.Tag);
        else visible.Withdraw(machine.Url, note.Tag);
        return false;
    }

    internal static AppNotification Build(Presented item)
    {
        var note = item.Notice;
        var room = note.Room ?? "-";
        var builder = new AppNotificationBuilder().SetTag(item.Tag).AddArgument("id", item.Key).AddArgument("action", "open")
            .AddArgument("source", item.RouteKey).AddArgument("room", room).AddArgument("home", note.HomeRoute ? "1" : "0")
            .AddText(Notice.Shorten(note.Title, 96)).AddText(Notice.Shorten(note.Body, 480));
        AppNotificationButton Button(string title, string action) => new AppNotificationButton(title)
            .AddArgument("id", item.Key).AddArgument("action", action)
            .AddArgument("source", item.RouteKey).AddArgument("room", room).AddArgument("home", note.HomeRoute ? "1" : "0");
        if (item.HistoryGroup is { } group) builder.SetGroup(group);
        if (note.Actionable && note.Fits(new Windows.UI.ViewManagement.UISettings().TextScaleFactor))
            builder.AddButton(Button("Approve", "approve")).AddButton(Button("Deny", "deny"));
        else if (note.MayReply) builder.AddTextBox("text", "Reply", "Reply").AddButton(Button("Send", "reply").SetInputId("text"));
        return builder.BuildNotification();
    }

    static void Invoked(AppNotificationManager sender, AppNotificationActivatedEventArgs args) =>
        ui?.TryEnqueue(() => Activate(args));

    internal static async void Activate(AppNotificationActivatedEventArgs args)
    {
        if (!args.Arguments.TryGetValue("id", out string? key) || !args.Arguments.TryGetValue("action", out string? action))
        {
            Desktop.Show();
            return;
        }
        if (!invoked.Add(key)) return;
        args.Arguments.TryGetValue("source", out string? route);
        args.Arguments.TryGetValue("room", out string? room);
        args.UserInput.TryGetValue("text", out string? text);
        var source = Presented.Source(Desktop.SavedSession, route);
        if (source == null)
        {
            Desktop.Failure("Pair the computer that sent this notification to open the chat.",
                text: action == "reply" ? text : null);
            return;
        }
        // Toast history from an older build has no home flag.
        var target = Destination.Notification(source, room, args.Arguments.TryGetValue("home", out var home) && home == "1");
        var unlocked = Unlocked();
        var item = visible.Take(key, action, unlocked);
        if (action == "open") { Desktop.Show(target); return; }
        if (item != null && lifetime != null && source == item.Machine && item.Notice.Room == room &&
            connections.GetValueOrDefault(source.Url)?.CanAct == true)
        {
            var pairing = Desktop.PairingGeneration;
            try
            {
                await item.Notice.AnswerAsync(source, action, text, Unlocked(), lifetime.Token);
                if (Desktop.PairingGeneration == pairing) Remove(source, item.Notice.Tag);
                return;
            }
            catch
            {
                // A sign-out clears every local draft. Do not recreate one
                // after an in-flight answer is cancelled by that sign-out.
                if (Desktop.PairingGeneration != pairing || Desktop.SavedSession?.Machines.Any(m =>
                    m.Url == source.Url && m.Token == source.Token) != true) return;
            }
        }
        Desktop.Show(target);
        if (action == "reply" && target != null && !string.IsNullOrEmpty(text))
            Desktop.Failure("Your reply wasn't sent. It will go into this chat’s draft.", source, room, text);
        else Desktop.Failure(unlocked ? "Your decision wasn't sent. Review the request in the chat."
            : "Unlock, then review the request in the chat.");
    }

    public static void Remove(Machine machine, string tag)
    {
        visible.Withdraw(machine.Url, tag);
        RemoveTag(Presented.TagOf(machine.Url, tag));
    }

    static async void RemoveTag(string tag)
    {
        if (!registered) return;
        try { await Manager.RemoveByTagAsync(tag); }
        catch { /* The desktop may already have removed this toast. */ }
    }

    internal static async void ClearHistory()
    {
        Stop();
        try { await Manager.RemoveAllAsync(); }
        catch { /* Notification Center may not be installed. */ }
    }

    public static void Stop(bool exiting = false)
    {
        lifetime?.Cancel();
        lifetime?.Dispose();
        lifetime = null;
        listening = null;
        refused.Clear();
        connections.Clear();
        foreach (var item in visible.Reset())
            if (!exiting) Remove(item.Machine, item.Notice.Tag);
        if (!exiting || !registered) return;
        try
        {
            Manager.NotificationInvoked -= Invoked;
            Manager.Unregister();
        }
        catch { }
        registered = false;
        ui = null;
    }

    [DllImport("user32")] static extern nint OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32")] static extern bool CloseDesktop(nint desktop);
    [DllImport("user32", CharSet = CharSet.Unicode)]
    static extern bool GetUserObjectInformationW(nint handle, int index, StringBuilder value, uint size, out uint needed);

    [DllImport("wtsapi32")]
    static extern bool WTSQuerySessionInformationW(nint server, int id, int info, out nint buffer, out int length);
    [DllImport("wtsapi32")] static extern void WTSFreeMemory(nint buffer);

    // Only the normal interactive desktop may answer. No access, a locked
    // workstation, a disconnected session or the UAC desktop all fail closed.
    static bool Unlocked()
    {
        // WTSConnectState for the calling session. A disconnected remote
        // desktop can still have an accessible default input desktop.
        if (!WTSQuerySessionInformationW(0, -1, 8, out var state, out var length)) return false;
        try { if (length < sizeof(int) || Marshal.ReadInt32(state) != 0) return false; }
        finally { WTSFreeMemory(state); }
        nint desktop = OpenInputDesktop(0, false, 0x0001 | 0x0100);
        if (desktop == 0) return false;
        try
        {
            var name = new StringBuilder(128);
            return GetUserObjectInformationW(desktop, 2, name, 256, out _) &&
                string.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
        }
        finally { CloseDesktop(desktop); }
    }
}
