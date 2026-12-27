using static Crosstalk.CrashNote;

namespace Crosstalk;

internal static class Diagnostics
{
    public static readonly string Folder = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Crosstalk");

#if CROSSTALK_FIXTURE
    static readonly bool capture = Environment.GetCommandLineArgs().Contains("--capture");
#endif
    static Stage current;

    public static void At(Stage stage)
    {
        current = stage;
#if CROSSTALK_FIXTURE
        if (capture)
            try { Console.Error.WriteLine($"Windows: {stage}"); } catch { }
#endif
    }

    public static void Failure(Exception? error)
    {
        try
        {
            var note = Describe(current, error);
#if CROSSTALK_FIXTURE
            // Only the isolated fixture build can report diagnostic text from synthetic data.
            if (capture) Console.Error.WriteLine($"{note}\n{error?.Message}");

#endif
            Directory.CreateDirectory(Folder);
            File.WriteAllText(Path.Combine(Folder, "windows-crash.log"), note);
        }
        catch { /* Logging must never replace an exception. */ }
    }
}
