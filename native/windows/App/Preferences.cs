using Microsoft.Windows.AppLifecycle;
using System.Text.Json;
using Windows.Graphics;
using Microsoft.UI.Windowing;

namespace Crosstalk;

internal sealed record Preferences(bool Notes = true, bool Startup = false, bool Shortcut = false, bool SendTo = false, int Width = 0, int Height = 0, int? X = null, int? Y = null, bool Maximized = false, bool TrayExplained = false,
    // Updates by itself, the version (and its release) being put in, and the release that didn't start here (SelfUpdate.cs).
    bool Updates = true, string? UpdateTried = null, string? UpdateFailed = null)
{
    static string FileName => Path.Combine(Diagnostics.Folder, "desktop.json");
    public static Preferences Current { get; private set; } = new();
    public static void Apply()
    {
        try { Current = JsonSerializer.Deserialize<Preferences>(File.ReadAllText(FileName)) ?? new(); }
        catch { Current = new(); }
    }
    static RectInt32? normal;
    public static void Restore(AppWindow window)
    {
        var p = Current;
        if (p.Width is >= 520 and <= 10000 && p.Height is >= 400 and <= 10000)
        {
            var rect = new RectInt32(p.X ?? window.Position.X, p.Y ?? window.Position.Y, p.Width, p.Height);
            var area = DisplayArea.GetFromRect(rect, DisplayAreaFallback.Nearest).WorkArea;
            rect.Width = Math.Min(rect.Width, area.Width);
            rect.Height = Math.Min(rect.Height, area.Height);
            rect.X = Math.Clamp(rect.X, area.X, area.X + area.Width - rect.Width);
            rect.Y = Math.Clamp(rect.Y, area.Y, area.Y + area.Height - rect.Height);
            window.MoveAndResize(rect);
        }
        void Track()
        {
            if (window.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Restored })
                normal = new RectInt32(window.Position.X, window.Position.Y, window.Size.Width, window.Size.Height);
        }
        Track();
        window.Changed += (_, args) => { if (args.DidPositionChange || args.DidSizeChange) Track(); };
    }

    public static void Remember(AppWindow window)
    {
        try
        {
            if (normal is not { } r) return;
            bool maximized = window.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Maximized };
            Save(Current with { X = r.X, Y = r.Y, Width = r.Width, Height = r.Height, Maximized = maximized });
        }
        catch { /* A read-only profile need not prevent closing. */ }
    }
    public static void Save(Preferences next)
    {
        if (next.SendTo != Current.SendTo) Explorer.SetEnabled(next.SendTo);
        if (next.Startup != Current.Startup)
        {
            if (next.Startup) ActivationRegistrationManager.RegisterForStartupActivation("Crosstalk", "");
            else ActivationRegistrationManager.UnregisterForStartupActivation("Crosstalk");
        }
        Directory.CreateDirectory(Diagnostics.Folder);
        File.WriteAllText(FileName, JsonSerializer.Serialize(next));
        Current = next;
    }
}
