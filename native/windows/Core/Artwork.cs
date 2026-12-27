using System.Globalization;

namespace Crosstalk;

// This parser accepts only path data and numeric view boxes. A page can never
// supply XML, an image URL, a font or a resource reference to the native decoder.
public static class Artwork
{
    public static string? Svg(string? path, string? box, uint rgb, bool stroke)
    {
        if (path is not { Length: > 1 and <= 32768 } || path[0] is not ('m' or 'M') ||
            path.Any(c => !"MmZzLlHhVvCcSsQqTtAa0123456789 +-,.eE".Contains(c))) return null;
        box ??= "0 0 24 24";
        if (box.Length > 128) return null;
        var values = box.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (values.Length != 4) return null;
        for (int i = 0; i < 4; i++)
        {
            if (!double.TryParse(values[i], NumberStyles.Float, CultureInfo.InvariantCulture, out var n)
                || !double.IsFinite(n) || Math.Abs(n) > 65536 || i > 1 && n < .01) return null;
            values[i] = n.ToString(CultureInfo.InvariantCulture);
        }
        var paint = stroke
            ? $"fill='none' stroke='#{rgb & 0xFFFFFF:X6}' stroke-width='1.8' stroke-linejoin='round' stroke-linecap='round'"
            : $"fill='#{rgb & 0xFFFFFF:X6}' fill-rule='evenodd'";
        return $"<svg xmlns='http://www.w3.org/2000/svg' width='64' height='64' viewBox='{string.Join(" ", values)}'>" +
            $"<path {paint} d='{path}'/></svg>";
    }
}
