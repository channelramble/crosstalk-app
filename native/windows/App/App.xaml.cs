using Microsoft.UI.Xaml;

namespace Crosstalk;

public partial class App : Application
{
#if CROSSTALK_FIXTURE
    private Shell? window;
#endif
    public App()
    {
        UnhandledException += (_, e) => Diagnostics.Failure(e.Exception);
        AppDomain.CurrentDomain.UnhandledException += (_, e) => Diagnostics.Failure(e.ExceptionObject as Exception);
        TaskScheduler.UnobservedTaskException += (_, e) => Diagnostics.Failure(e.Exception);
        Diagnostics.At(CrashNote.Stage.Resources);
        try { InitializeComponent(); }
        catch (Exception error) { Diagnostics.Failure(error); throw; }
    }

    protected override async void OnLaunched(LaunchActivatedEventArgs args)
    {
        try
        {
            Diagnostics.At(CrashNote.Stage.Window);
#if CROSSTALK_FIXTURE
            string[] flags = Environment.GetCommandLineArgs();
            if (!flags.Contains("--capture")) { Environment.Exit(10); return; }
            window = new Shell(flags.Contains("--demo"), flags.Contains("--dark"), true);
            Diagnostics.At(CrashNote.Stage.Activate);
            window.Activate();
            await Task.CompletedTask;
#else
            await Desktop.Launch();
#endif
        }
        catch (Exception error) { Diagnostics.Failure(error); throw; }
    }
}
