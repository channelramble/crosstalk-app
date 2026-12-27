using System.Buffers.Binary;
using System.Text;
using Crosstalk;

internal static class ReviewDrop
{
    static byte[] Offer(params string[] paths)
    {
        byte[] strings = Encoding.Unicode.GetBytes(string.Join("\0", paths) + "\0\0");
        var buffer = new byte[strings.Length + 20];
        BinaryPrimitives.WriteInt32LittleEndian(buffer, 20);
        BinaryPrimitives.WriteInt32LittleEndian(buffer.AsSpan(16), 1);
        strings.CopyTo(buffer, 20);
        return buffer;
    }

    internal static void Run(Action<bool, string> check)
    {
        const string file = @"C:\Garden\Planting plan.txt";
        const string folder = @"D:\Garden\Fougères";
        const short files = ShellDrop.FileList, text = ShellDrop.UnicodeText;
        var offer = Offer(file);
        check(ShellDrop.Decode(files, offer) is { Paths: [file], Text: "" }, "Read one local file");
        check(ShellDrop.Decode(files, Offer(file, folder)) is { Paths: [file, folder] },
            "Preserve the entire selection for the folder check");
        var many = Enumerable.Range(0, 21).Select(i => $@"C:\Garden\File{i}").ToArray();
        check(ShellDrop.Decode(files, Offer(many[..20]))?.Paths.Length == 20 &&
            ShellDrop.Decode(files, Offer(many)) == null, "Never truncate a selection above the upload limit");
        foreach (var path in new[] { @"\\server\docs\note", @"\\?\C:\notes", @"C:\docs\file:stream",
            @"..\note", @"C:\docs\..\note", "C:\\docs\\hide\nname", "https://files.example.org/test" })
            check(ShellDrop.Decode(files, Offer(file, path)) == null, "Reject the entire unsafe selection");
        check(ShellDrop.Decode(files, offer[..^2]) == null && ShellDrop.Decode(files, Offer()) == null,
            "A file drop needs names and a double terminator");
        foreach (int offset in new[] { -1, 0, 19, 21, int.MaxValue })
        {
            var malformed = Offer(file);
            BinaryPrimitives.WriteInt32LittleEndian(malformed, offset);
            check(ShellDrop.Decode(files, malformed) == null, "Reject invalid DROPFILES offset");
        }
        offer[16] = 0;
        check(ShellDrop.Decode(files, offer) == null && ShellDrop.Decode(99, offer) == null,
            "Reject unsupported encodings and formats");
        check(ShellDrop.Decode(text, Encoding.Unicode.GetBytes(file + "\0")) is { Paths: [], Text: file },
            "A path in text stays text");
        check(ShellDrop.Decode(text, Encoding.Unicode.GetBytes("draft")) == null &&
            ShellDrop.Decode(text, Encoding.Unicode.GetBytes(new string('x', 100001) + "\0")) == null &&
            ShellDrop.Decode(text, new byte[ShellDrop.MaximumBytes + 1]) == null, "Reject unbounded text");
    }
}
