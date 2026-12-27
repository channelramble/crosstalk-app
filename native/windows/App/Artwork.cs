using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media.Imaging;
using Windows.Storage.Streams;
using Windows.UI;

namespace Crosstalk;

internal sealed partial class Shell
{
    // Rows reuse the same marks. Keep the cache on the UI thread and bound its
    // size so a future hub can't retain a new image with every list revision.
    readonly Dictionary<string, SvgImageSource> artwork = new();

    ImageIcon? Vector(string? path, string? box, Color color, bool stroke, double size)
    {
        uint rgb = (uint)(color.R << 16 | color.G << 8 | color.B);
        if (Artwork.Svg(path, box, rgb, stroke) is not { } xml) return null;
        if (!artwork.TryGetValue(xml, out var source))
        {
            if (artwork.Count >= 64) artwork.Clear();
            source = new SvgImageSource { RasterizePixelWidth = 64, RasterizePixelHeight = 64 };
            artwork[xml] = source;
            _ = LoadSource(source, xml);
        }
        return new ImageIcon { Source = source, Width = size, Height = size };
    }

    static async Task LoadSource(SvgImageSource source, string xml)
    {
        try
        {
            using var stream = new InMemoryRandomAccessStream();
            using var writer = new DataWriter(stream);
            writer.WriteString(xml);
            await writer.StoreAsync();
            writer.DetachStream();
            stream.Seek(0);
            await source.SetSourceAsync(stream);
        }
        catch (Exception) { /* An invalid outline must not break the remaining controls. */ }
    }
}
