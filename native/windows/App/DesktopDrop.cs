using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

namespace Crosstalk;

// IDropTarget receives POINTL by value and returns only DROPEFFECT_COPY or
// DROPEFFECT_NONE. The window belongs to this UI thread. Windows continues
// to enforce the integrity boundary between drag source and destination.
[ComVisible(true), Guid("00000122-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IDesktopDropTarget
{
    [PreserveSig] int DragEnter(IDataObject data, uint keys, DropPoint point, ref uint effect);
    [PreserveSig] int DragOver(uint keys, DropPoint point, ref uint effect);
    [PreserveSig] int DragLeave();
    [PreserveSig] int Drop(IDataObject data, uint keys, DropPoint point, ref uint effect);
}

[StructLayout(LayoutKind.Sequential)]
public struct DropPoint { public int X, Y; }

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class DesktopDrop : IDesktopDropTarget, IDisposable
{
    [DllImport("shell32")] static extern bool IsUserAnAdmin();
    [DllImport("user32")] static extern bool ScreenToClient(nint window, ref DropPoint point);
    [DllImport("ole32")] static extern int OleInitialize(nint reserved);
    [DllImport("ole32")] static extern void OleUninitialize();
    [DllImport("ole32")] static extern int RegisterDragDrop(nint window, IDesktopDropTarget target);
    [DllImport("ole32")] static extern int RevokeDragDrop(nint window);
    [DllImport("ole32")] static extern void ReleaseStgMedium(ref STGMEDIUM medium);
    [DllImport("kernel32")] static extern nuint GlobalSize(nint memory);
    [DllImport("kernel32")] static extern nint GlobalLock(nint memory);
    [DllImport("kernel32")] static extern bool GlobalUnlock(nint memory);

    readonly nint window;
    readonly Func<int, int, bool> hit;
    readonly Action<ShellDrop?> receive;
    short format;
    bool disposed;

    DesktopDrop(nint window, Func<int, int, bool> hit, Action<ShellDrop?> receive) =>
        (this.window, this.hit, this.receive) = (window, hit, receive);

    // WinUI drag/drop is unavailable when elevated. Use the desktop API in
    // that case only. Never displace a target registered by the framework.
    internal static DesktopDrop? AttachIfElevated(nint window, Func<int, int, bool> hit, Action<ShellDrop?> receive)
    {
        if (!IsUserAnAdmin() || Thread.CurrentThread.GetApartmentState() != ApartmentState.STA) return null;
        var target = new DesktopDrop(window, hit, receive);
        // Each shell balances its own initialization, including S_FALSE
        // when a peer window already initialized OLE on this UI thread.
        if (OleInitialize(0) < 0) return null;
        try
        {
            if (RegisterDragDrop(window, target) == 0) return target;
        }
        catch (Exception) { /* Keep the normal XAML path if registration is unsupported. */ }
        OleUninitialize();
        return null;
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        try { RevokeDragDrop(window); }
        finally { OleUninitialize(); }
    }

    static FORMATETC Offer(short id) => new()
    {
        cfFormat = id, lindex = -1, dwAspect = DVASPECT.DVASPECT_CONTENT, tymed = TYMED.TYMED_HGLOBAL
    };

    static bool Has(IDataObject data, short id)
    {
        var offer = Offer(id);
        return data.QueryGetData(ref offer) == 0;
    }

    bool Inside(DropPoint point) => !disposed && ScreenToClient(window, ref point) && hit(point.X, point.Y);

    public int DragEnter(IDataObject data, uint keys, DropPoint point, ref uint effect)
    {
        format = 0;
        try
        {
            if (Has(data, ShellDrop.FileList)) format = ShellDrop.FileList;
            else if (Has(data, ShellDrop.UnicodeText)) format = ShellDrop.UnicodeText;
        }
        catch (Exception) { /* The source may already have closed. */ }
        return DragOver(keys, point, ref effect);
    }

    public int DragOver(uint keys, DropPoint point, ref uint effect)
    {
        try { effect = format != 0 && Inside(point) ? effect & 1u : 0; }
        catch (Exception) { effect = 0; }
        return 0;
    }

    public int DragLeave() { format = 0; return 0; }

    public int Drop(IDataObject data, uint keys, DropPoint point, ref uint effect)
    {
        bool copy = (effect & 1) != 0;
        effect = 0;
        var offer = Offer(format);
        format = 0;
        try
        {
            if (!copy || offer.cfFormat == 0 || !Inside(point)) return 0;
            data.GetData(ref offer, out var medium);
            ShellDrop? drop;
            try { drop = Read(offer.cfFormat, medium); }
            finally { ReleaseStgMedium(ref medium); }
            if (!Inside(point)) return 0;
            receive(drop);
            if (drop != null) effect = 1;
        }
        catch (Exception) { /* Never propagate managed exceptions through an OLE callback. */ }
        return 0;
    }

    static ShellDrop? Read(short id, STGMEDIUM medium)
    {
        if (medium.tymed != TYMED.TYMED_HGLOBAL || medium.unionmember == 0) return null;
        nuint size = GlobalSize(medium.unionmember);
        if (size == 0 || size > ShellDrop.MaximumBytes) return null;
        nint pointer = GlobalLock(medium.unionmember);
        if (pointer == 0) return null;
        try
        {
            var bytes = new byte[(int)size];
            Marshal.Copy(pointer, bytes, 0, bytes.Length);
            return ShellDrop.Decode(id, bytes);
        }
        finally { GlobalUnlock(medium.unionmember); }
    }
}
