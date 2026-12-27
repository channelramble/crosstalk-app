using System.Diagnostics;
using System.Text;

namespace Crosstalk;

// Only code metadata is safe to log. Exception messages, stack trace strings,
// filenames, URLs and the page itself can all contain sign-in data.
public static class CrashNote
{
    public enum Stage
    {
        Resources, Window, Controls, Backdrop, Title, Activate, Loaded, Pair, Environment,
        Controller, Navigation, Ready, List, Chrome, Look, Session, Clear, Capture, Closing, Fixture
    }

    public static string Describe(Stage stage, Exception? error)
    {
        var note = new StringBuilder().AppendLine($"Crosstalk Windows · {stage}");
        for (int i = 0; i < 5 && error != null; i++, error = error.InnerException)
        {
            note.AppendLine($"{error.GetType().FullName} 0x{error.HResult:X8}");
            foreach (var frame in new StackTrace(error, false).GetFrames().Take(48))
            {
                var method = frame.GetMethod();
                if (method != null) note.AppendLine($"  {method.DeclaringType?.FullName}.{method.Name} +{frame.GetILOffset()}");
            }
        }
        return note.ToString();
    }
}
