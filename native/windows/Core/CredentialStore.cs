using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;

namespace Crosstalk;

/// <summary>Keep the encrypted session in per-user local app data, outside the WebView and roaming profile.</summary>
[SupportedOSPlatform("windows")]
internal sealed class CredentialStore(string folder) : ISecrets
{
    readonly string path = Path.Combine(folder, "pairing.dpapi");
    readonly string pending = Path.Combine(folder, "pairing.dpapi.new");

    public string? Read()
    {
        // No recovery from an incomplete write. An earlier sign-out must never be undone.
        // File.Exists also returns false for denied access. Only a missing
        // file or folder means this Windows account has no saved data.
        byte[] encrypted;
        try { encrypted = File.ReadAllBytes(path); }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
        var bytes = ProtectedData.Unprotect(encrypted, null, DataProtectionScope.CurrentUser);
        try { return Encoding.UTF8.GetString(bytes); }
        finally { CryptographicOperations.ZeroMemory(bytes); }
    }

    public void Write(string? value)
    {
        if (value is null)
        {
            File.Delete(path);
            File.Delete(pending);
            return;
        }
        Directory.CreateDirectory(folder);
        var bytes = Encoding.UTF8.GetBytes(value);
        try
        {
            var encrypted = ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser);
            File.WriteAllBytes(pending, encrypted);
            File.Move(pending, path, overwrite: true);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes);
            File.Delete(pending);
        }
    }
}
