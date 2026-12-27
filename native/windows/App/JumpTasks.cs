using System.Runtime.InteropServices;

namespace Crosstalk;

// The Windows.UI.StartScreen JumpList API requires a package identity.
// Explorer also exposes a task list for classic, per-user desktop installations.
internal static class JumpTasks
{
    static object Create(string clsid) => Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid(clsid))!)!;

    internal static void Install()
    {
        try
        {
            var list = (IDestinationList)Create("77F10CF0-3DB5-4966-B520-B7C54FD35ED6");
            Guid array = typeof(IObjectArray).GUID;
            list.BeginList(out _, in array, out _);
            try
            {
                var tasks = (IObjectCollection)Create("2D3468C1-36A7-43B6-AC24-D3F02FD9607A");
                tasks.AddObject(Link("New window", "--new-window"));
                tasks.AddObject(Link("Bookmarks", "--bookmarks"));
                list.AddUserTasks((IObjectArray)tasks);
                list.CommitList();
            }
            catch { list.AbortList(); }
        }
        catch (Exception) { /* Jump lists may be disabled by desktop policy. */ }
    }

    static IShellLink Link(string title, string arguments)
    {
        var link = (IShellLink)Create("00021401-0000-0000-C000-000000000046");
        link.SetPath(Environment.ProcessPath!);
        link.SetArguments(arguments);
        link.SetIconLocation(Environment.ProcessPath!, 0);
        link.SetDescription(title);
        var properties = (IPropertyStore)link;
        var name = new PropertyKey { Format = new Guid("F29F85E0-4FF9-1068-AB91-08002B27B3D9"), Id = 2 };
        var value = new PropVariant { Type = 31, Text = Marshal.StringToCoTaskMemUni(title) }; // VT_LPWSTR
        try { properties.SetValue(in name, in value); properties.Commit(); }
        finally { Marshal.FreeCoTaskMem(value.Text); }
        return link;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct PropertyKey { public Guid Format; public uint Id; }
    [StructLayout(LayoutKind.Explicit, Size = 24)]
    struct PropVariant { [FieldOffset(0)] public ushort Type; [FieldOffset(8)] public nint Text; }

    [ComImport, Guid("6332DEBF-87B5-4670-90C0-5E57B408A49E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDestinationList
    {
        void SetAppId();
        void BeginList(out uint slots, in Guid iid, [MarshalAs(UnmanagedType.Interface)] out IObjectArray removed);
        void AppendCategory();
        void AppendKnownCategory();
        void AddUserTasks(IObjectArray tasks);
        void CommitList();
        void GetRemovedDestinations();
        void DeleteList();
        void AbortList();
    }
    [ComImport, Guid("92CA9DCD-5622-4BBA-A805-5E9F541BD8C9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IObjectArray { void GetCount(); void GetAt(); }
    [ComImport, Guid("5632B1A4-E38A-400A-928A-D4CD63230295"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IObjectCollection
    {
        void GetCount(); void GetAt();
        void AddObject([MarshalAs(UnmanagedType.IUnknown)] object item);
    }
    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellLink
    {
        void GetPath(); void GetIDList(); void SetIDList(); void GetDescription();
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetWorkingDirectory(); void SetWorkingDirectory(); void GetArguments();
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
        void GetHotkey(); void SetHotkey(); void GetShowCmd(); void SetShowCmd(); void GetIconLocation();
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
        void SetRelativePath(); void Resolve();
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        void GetCount(); void GetAt(); void GetValue();
        void SetValue(in PropertyKey key, in PropVariant value);
        void Commit();
    }
}
