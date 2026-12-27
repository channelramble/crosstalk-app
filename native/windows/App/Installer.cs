using Microsoft.UI.Dispatching;

namespace Crosstalk;

// Only the running process owns this marker. Setup asks for an orderly
// shutdown through a local event and never kills the app or a WebView process.
internal static class Installer
{
    const string Marker = @"Local\Crosstalk.Desktop.Running.v1";
    const string Shutdown = @"Local\Crosstalk.Desktop.Setup.v1";
    static Mutex? marker;
    static EventWaitHandle? stop;
    static RegisteredWaitHandle? registration;

    internal static void Listen(DispatcherQueue queue)
    {
        stop = new(false, EventResetMode.AutoReset, Shutdown);
        registration = ThreadPool.RegisterWaitForSingleObject(stop, (_, _) =>
            queue.TryEnqueue(Desktop.Quit), null, Timeout.Infinite, true);
        marker = new Mutex(false, Marker);
    }

    internal static int RequestStop()
    {
        if (!Mutex.TryOpenExisting(Marker, out var running)) return 0;
        running.Dispose();
        if (!EventWaitHandle.TryOpenExisting(Shutdown, out var shutdown)) return 1;
        using (shutdown) shutdown.Set();
        for (int attempt = 0; attempt < 200; attempt++)
        {
            Thread.Sleep(100);
            if (!Mutex.TryOpenExisting(Marker, out running)) return 0;
            running.Dispose();
        }
        return 1;
    }
}
