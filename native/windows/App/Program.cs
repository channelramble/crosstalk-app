using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;

namespace Crosstalk;

/// <summary>
/// WebView2 opens only on a single-threaded window ("Cannot change thread mode after it is set"). The start that XAML's
/// compiler writes by itself didn't give it one, so this one is used instead (DISABLE_XAML_GENERATED_MAIN).
/// </summary>
internal static class Program
{
    [STAThread]
    static void Main()
    {
        WinRT.ComWrappersSupport.InitializeComWrappers();
        if (Environment.GetCommandLineArgs() is [_, "--shutdown-for-setup"])
        {
            Environment.ExitCode = Installer.RequestStop();
            return;
        }
        if (Environment.GetCommandLineArgs() is [_, "--unregister"])
        {
            Desktop.Unregister();
            return;
        }
        Application.Start(start =>
        {
            SynchronizationContext.SetSynchronizationContext(new DispatcherQueueSynchronizationContext(DispatcherQueue.GetForCurrentThread()));
            new App();
        });
    }
}
