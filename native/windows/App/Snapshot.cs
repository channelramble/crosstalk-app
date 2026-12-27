using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media.Imaging;
using Microsoft.Web.WebView2.Core;
using Windows.Foundation;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace Crosstalk;

/// <summary>Capture this app's client area only. WebView2 is a separate composition surface, invisible to
/// RenderTargetBitmap. Use its own capture API at the real position and scale of the control.</summary>
internal static class Snapshot
{
    public static async Task SaveAsync(FrameworkElement root, WebView2 view, string name)
    {
        var target = new RenderTargetBitmap();
        await target.RenderAsync(root);
        int w = target.PixelWidth, h = target.PixelHeight;
        if (w < 700 || h < 400) throw new InvalidDataException();
        var rgba = new byte[w * h * 4];
        using (var reader = DataReader.FromBuffer(await target.GetPixelsAsync())) reader.ReadBytes(rgba);
        var at = view.TransformToVisual(root).TransformBounds(new Rect(0, 0, view.ActualWidth, view.ActualHeight));
        // TransformToVisual returns the root's logical coordinates. The bitmap
        // always starts at the physical left, including a mirrored WinUI root.
        double x = root.FlowDirection == FlowDirection.RightToLeft ? root.ActualWidth - at.Right : at.X;
        int left = (int)Math.Round(x * w / root.ActualWidth);
        int top = (int)Math.Round(at.Y * h / root.ActualHeight);
        int width = Math.Min(w - left, (int)Math.Round(view.ActualWidth * w / root.ActualWidth));
        int height = Math.Min(h - top, (int)Math.Round(view.ActualHeight * h / root.ActualHeight));
        if (left < 0 || top < 0 || width <= 0 || height <= 0) throw new InvalidDataException();
        using var page = new InMemoryRandomAccessStream();
        await view.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, page);
        page.Seek(0);
        var decoder = await BitmapDecoder.CreateAsync(page);
        var frame = await decoder.GetPixelDataAsync(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied,
            new BitmapTransform { ScaledWidth = (uint)width, ScaledHeight = (uint)height },
            ExifOrientationMode.IgnoreExifOrientation, ColorManagementMode.DoNotColorManage);
        var pixels = frame.DetachPixelData();
        for (int y = 0; y < height; y++)
            System.Buffer.BlockCopy(pixels, y * width * 4, rgba, ((y + top) * w + left) * 4, width * 4);
        using var png = new InMemoryRandomAccessStream();
        var encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, png);
        encoder.SetPixelData(BitmapPixelFormat.Bgra8, BitmapAlphaMode.Premultiplied, (uint)w, (uint)h, 96, 96, rgba);
        await encoder.FlushAsync();
        png.Seek(0);
        using var file = new FileStream(name, FileMode.CreateNew);
        using var source = png.AsStreamForRead();
        await source.CopyToAsync(file);
    }
}
