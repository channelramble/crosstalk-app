using System.Reflection;
using System.Runtime.InteropServices;

namespace Crosstalk;

internal sealed partial class Shell
{
    internal static string Installed => typeof(App).Assembly.GetName().Version!.ToString(3);
    static string Build => typeof(App).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
        .FirstOrDefault(a => a.Key == "CrosstalkBuild")?.Value ?? "1";

    /// When this window last came to the front or left it.
    long left = Environment.TickCount64;
    internal bool InFront => active;

    internal void TellUpdate()
    {
        if (!ready || !isDesktop) return;
        try { Send(SelfUpdate.Message); }
        catch (Exception error) { Diagnostics.Failure(error); }
    }

    /// Nothing is open or on its way in this window, and it hasn't been in front for five minutes, or nobody has touched the
    /// computer for twenty.
    internal bool OutOfUse => dialogs.CurrentCount > 0 && transfers.Children.Count == 0 && pairingAttempt == null && profileRead &&
        (!active && Environment.TickCount64 - left > 5 * 60_000 || Untouched() > 20 * 60_000);

    /// The page knows what closing it would take away: files on their way, a dialog, dictation, a terminal.
    internal async Task<bool> Busy()
    {
        if (!ready || browser?.CoreWebView2 is not { } core) return false;
        try
        {
            var answer = core.ExecuteScriptAsync("window.crosstalkNativeBusy?.() === true").AsTask();
            return await answer.WaitAsync(TimeSpan.FromSeconds(5)) != "false";
        }
        catch (Exception) { return true; }
    }

    [StructLayout(LayoutKind.Sequential)] struct LastInput { public int Size; public uint Time; }
    [DllImport("user32")] static extern bool GetLastInputInfo(ref LastInput last);
    static long Untouched()
    {
        var last = new LastInput { Size = Marshal.SizeOf<LastInput>() };
        return GetLastInputInfo(ref last) ? unchecked((uint)Environment.TickCount - last.Time) : 0;
    }
}
