using System.Buffers.Binary;
using System.Runtime.InteropServices;

namespace Crosstalk;

// Decode a bounded copy of a desktop drag offer. Never interpret a text drop
// as a path or open a path just because an external source advertised it.
internal sealed record ShellDrop(string[] Paths, string Text)
{
    internal const short UnicodeText = 13, FileList = 15; // CF_UNICODETEXT, CF_HDROP
    internal const int MaximumBytes = 2 * 1024 * 1024;

    internal static bool LocalPath(string path) =>
        path.Length is >= 4 and < 32768 && char.IsAsciiLetter(path[0]) && path[1] == ':' && path[2] == '\\' &&
        !path.AsSpan(2).ContainsAny(':', '/') && !path.Any(char.IsControl) &&
        !path[3..].Split('\\').Any(segment => segment is "" or "." or "..");

    internal static ShellDrop? Decode(short format, ReadOnlySpan<byte> data)
    {
        if (data.Length > MaximumBytes) return null;
        if (format == UnicodeText)
        {
            var chars = MemoryMarshal.Cast<byte, char>(data);
            int end = chars.IndexOf('\0');
            return end is > 0 and <= 100000 ? new([], chars[..end].ToString()) : null;
        }
        // DROPFILES contains an offset in bytes and a BOOL at offset 16.
        // Modern Explorer supplies UTF-16. Decline ANSI and malformed lists.
        if (format != FileList || data.Length < 24 || BinaryPrimitives.ReadInt32LittleEndian(data[16..]) == 0) return null;
        int start = BinaryPrimitives.ReadInt32LittleEndian(data);
        if (start < 20 || start % 2 != 0 || start > data.Length - 4) return null;
        var names = MemoryMarshal.Cast<byte, char>(data[start..]);
        var paths = new List<string>();
        while (!names.IsEmpty)
        {
            int end = names.IndexOf('\0');
            if (end == 0) return paths.Count > 0 ? new(paths.ToArray(), "") : null;
            if (end is < 0 or >= 32768 || paths.Count == 20) return null;
            var path = names[..end].ToString();
            if (!LocalPath(path)) return null;
            paths.Add(path);
            names = names[(end + 1)..];
        }
        return null; // A file list ends in two nul characters.
    }
}
