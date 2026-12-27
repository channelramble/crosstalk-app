using Crosstalk;
using System.Text;

internal static class ReviewPrivacy
{
    public static void Run(Action<bool, string> check)
    {
        if (!OperatingSystem.IsWindows()) return;
        var folder = Directory.CreateTempSubdirectory("ct-local-pairing-");
        try
        {
            var first = new CredentialStore(folder.FullName);
            check(first.Read() == null, "A new local pairing starts empty");
            string sample = "sample-only-" + Guid.NewGuid().ToString("N");
            first.Write(sample);
            var file = folder.GetFiles().Single();
            check(File.ReadAllBytes(file.FullName).AsSpan().IndexOf(Encoding.UTF8.GetBytes(sample)) < 0,
                "The session is absent from the local file in clear text");
            var reopened = new CredentialStore(folder.FullName);
            check(reopened.Read() == sample, "Reopen the local DPAPI store");
            reopened.Write("replacement");
            check(first.Read() == "replacement" && folder.GetFiles().Length == 1, "Replace the local pairing");
            File.Copy(file.FullName, file.FullName + ".new");
            reopened.Write(null);
            check(first.Read() == null && folder.GetFiles().Length == 0, "Sign-out removes committed and interrupted writes");
            Directory.CreateDirectory(file.FullName);
            try
            {
                first.Read();
                throw new InvalidOperationException("An inaccessible path cannot be treated as a new profile.");
            }
            catch (UnauthorizedAccessException) { check(Directory.Exists(file.FullName), "A blocked read leaves the path untouched"); }
        }
        finally { folder.Delete(true); }
    }
}
