// The same opaque, square iOS icon for local projects and unsigned archives.
// The source artwork fills the entire canvas. Drop the unused alpha channel.
import AppKit
let source = NSImage(contentsOfFile: CommandLine.arguments[1])!
let canvas = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024,
    bitsPerSample: 8, samplesPerPixel: 3, hasAlpha: false, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: canvas)
source.draw(in: NSRect(x: 0, y: 0, width: 1024, height: 1024))
NSGraphicsContext.current = nil
try canvas.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
