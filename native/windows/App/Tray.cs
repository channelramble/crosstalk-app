using System.Runtime.InteropServices;


namespace Crosstalk;

// No shell extension or background service. The tray is owned by the main HWND.
internal sealed class Tray : IDisposable
{
    const uint Callback = 0x8000 + 42;
    const int HotkeyId = 39;
    readonly nint hwnd;
    readonly Subclass procedure;
    readonly uint created = RegisterWindowMessageW("TaskbarCreated");
    IconData data;
    bool registered;
    public bool Visible { get; private set; }

    public Tray(nint window)
    {
        hwnd = window;
        procedure = Message;
        data = new IconData
        {
            Size = (uint)Marshal.SizeOf<IconData>(), Window = hwnd, Id = 1,
            Flags = 1 | 2 | 4, Message = Callback, Icon = LoadImageW(0, Path.Combine(AppContext.BaseDirectory, "icon.ico"), 1, 32, 32, 0x10), Tip = "Crosstalk"
        };
        if (!SetWindowSubclass(hwnd, procedure, 1, 0)) return;
        Visible = Shell_NotifyIconW(0, ref data);
        JumpTasks.Install();
    }

    static nint Badge(int count)
    {
        if (count <= 0) return 0;
        string text = count > 99 ? "99+" : count.ToString(System.Globalization.CultureInfo.InvariantCulture);
        // A 3x5 pixel font stays legible after Explorer reduces the overlay
        // to 16 CSS pixels, without a GDI text layer losing its alpha channel.
        int[] glyphs = [0b111_101_101_101_111, 0b010_110_010_010_111, 0b111_001_111_100_111,
            0b111_001_111_001_111, 0b101_101_111_001_001, 0b111_100_111_001_111,
            0b111_100_111_101_111, 0b111_001_010_010_010, 0b111_101_111_101_111,
            0b111_101_111_001_111, 0b000_010_111_010_000];
        byte[] pixels = new byte[32 * 32 * 4];
        int scale = text.Length == 1 ? 4 : text.Length == 2 ? 3 : 2;
        int left = (32 - (4 * text.Length - 1) * scale) / 2, top = (32 - 5 * scale) / 2;
        for (int y = 0; y < 32; y++)
        for (int x = 0; x < 32; x++)
        {
            if (Math.Pow(x - 15.5, 2) + Math.Pow(y - 15.5, 2) > 250) continue;
            int col = (x - left) / scale, row = (y - top) / scale;
            bool ink = x >= left && y >= top && col / 4 < text.Length && col % 4 < 3 && row < 5 &&
                (glyphs[text[col / 4] == '+' ? 10 : text[col / 4] - '0'] & (1 << (14 - row * 3 - col % 4))) != 0;
            int index = ((31 - y) * 32 + x) * 4;
            pixels[index] = ink ? (byte)255 : (byte)167;
            pixels[index + 1] = ink ? (byte)255 : (byte)74;
            pixels[index + 2] = ink ? (byte)255 : (byte)0;
            pixels[index + 3] = 255;
        }
        return CreateIcon(0, 32, 32, 1, 32, new byte[128], pixels);
    }

    public void Hotkey(bool enabled)
    {
        if (registered) UnregisterHotKey(hwnd, HotkeyId);
        registered = enabled && RegisterHotKey(hwnd, HotkeyId, 0x4006, 32);
        if (enabled && !registered) throw new InvalidOperationException();
    }

    public bool Explain()
    {
        var message = data;
        message.Flags = 0x10; // NIF_INFO
        message.InfoFlags = 1; // NIIF_INFO
        message.InfoTitle = "Crosstalk";
        message.Info = "Crosstalk keeps running here for notifications. Right-click the tray icon and choose Quit to stop it.";
        return Shell_NotifyIconW(1, ref message);
    }

    public void Count(int value)
    {
        data.Tip = value <= 0 ? "Crosstalk" : $"Crosstalk · {value} unread";
        Shell_NotifyIconW(1, ref data);
        try
        {
            // BadgeNotificationManager requires MSIX. This app uses the desktop taskbar overlay.
            var taskbar = (ITaskbar)Activator.CreateInstance(Type.GetTypeFromCLSID(new("56FDF344-FD6D-11d0-958A-006097C9A090"))!)!;
            taskbar.HrInit();
            var overlay = Badge(value);
            try { taskbar.SetOverlayIcon(hwnd, overlay, data.Tip); }
            finally { if (overlay != 0) DestroyIcon(overlay); }
        }
        catch (COMException) { }
    }

    nint Message(nint h, uint msg, nuint wp, nint lp, nuint id, nuint context)
    {
        try
        {
            if (msg == created) Visible = Shell_NotifyIconW(0, ref data);
            if (msg == 0x0312 && wp == HotkeyId) { Desktop.Show(); return 0; }
            if (msg == Callback)
            {
                if (lp == 0x0202) Desktop.Show();
                if (lp == 0x0205) Menu();
                return 0;
            }
        }
        catch (Exception e) { Diagnostics.Failure(e); }
        return DefSubclassProc(h, msg, wp, lp);
    }

    void Menu()
    {
        var menu = CreatePopupMenu();
        try
        {
            AppendMenuW(menu, 0, 1, "Open Crosstalk");
            AppendMenuW(menu, 0, 2, "New window");
            AppendMenuW(menu, 0, 3, "Quit");
            GetCursorPos(out var pt);
            SetForegroundWindow(hwnd);
            switch (TrackPopupMenu(menu, 0x102, pt.X, pt.Y, 0, hwnd, 0))
            {
                case 1: Desktop.Show(); break;
                case 2: Desktop.Open(); break;
                case 3: Desktop.Leave(); break;
            }
        }
        finally { DestroyMenu(menu); }
    }

    public void Dispose()
    {
        Hotkey(false);
        if (Visible) Shell_NotifyIconW(2, ref data);
        RemoveWindowSubclass(hwnd, procedure, 1);
        if (data.Icon != 0) DestroyIcon(data.Icon);
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct IconData
    {
        public uint Size;
        public nint Window;
        public uint Id, Flags, Message;
        public nint Icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Tip;
        public uint State, StateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string? Info;
        public uint Timeout;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string? InfoTitle;
        public uint InfoFlags;
        public Guid Guid;
        public nint BalloonIcon;
    }
    [ComImport, Guid("EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ITaskbar
    {
        void HrInit();
        void AddTab(); void DeleteTab(); void ActivateTab(); void SetActiveAlt(); void MarkFullscreenWindow();
        void SetProgressValue(); void SetProgressState(); void RegisterTab(); void UnregisterTab();
        void SetTabOrder(); void SetTabActive(); void ThumbBarAddButtons(); void ThumbBarUpdateButtons(); void ThumbBarSetImageList();
        void SetOverlayIcon(nint hwnd, nint icon, [MarshalAs(UnmanagedType.LPWStr)] string text);
    }
    delegate nint Subclass(nint h, uint m, nuint wp, nint lp, nuint id, nuint context);
    [DllImport("comctl32")] static extern bool SetWindowSubclass(nint h, Subclass proc, nuint id, nuint data);
    [DllImport("comctl32")] static extern bool RemoveWindowSubclass(nint h, Subclass proc, nuint id);
    [DllImport("comctl32")] static extern nint DefSubclassProc(nint h, uint m, nuint wp, nint lp);
    [DllImport("shell32")] static extern bool Shell_NotifyIconW(uint action, ref IconData data);
    [DllImport("user32", CharSet = CharSet.Unicode)] static extern uint RegisterWindowMessageW(string name);
    [DllImport("user32")] static extern bool RegisterHotKey(nint h, int id, uint mods, uint key);
    [DllImport("user32")] static extern bool UnregisterHotKey(nint h, int id);
    [DllImport("user32", CharSet = CharSet.Unicode)] static extern nint LoadImageW(nint app, string name, uint type, int width, int height, uint flags);
    [DllImport("user32")] static extern nint CreateIcon(nint instance, int width, int height, byte planes, byte bits, byte[] mask, byte[] pixels);
    [DllImport("user32")] static extern bool DestroyIcon(nint icon);
    [DllImport("user32")] static extern bool SetForegroundWindow(nint h);
    [DllImport("user32")] static extern nint CreatePopupMenu();
    [DllImport("user32")] static extern bool DestroyMenu(nint menu);
    [DllImport("user32")] static extern bool GetCursorPos(out System.Drawing.Point point);
    [DllImport("user32")] static extern uint TrackPopupMenu(nint menu, uint flags, int x, int y, int reserved, nint h, nint rect);
    [DllImport("user32", CharSet = CharSet.Unicode)] static extern bool AppendMenuW(nint menu, uint flags, nuint id, string name);
}
