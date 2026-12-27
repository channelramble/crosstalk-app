// The same opaque, square iOS icon for local projects and unsigned archives.
// The source artwork fills the entire canvas. Drop the unused alpha channel: App Store Connect refuses one.
import CoreGraphics
import Foundation
import ImageIO

let files = CommandLine.arguments.dropFirst().map { URL(fileURLWithPath: $0) as CFURL }
let artwork = CGImageSourceCreateImageAtIndex(CGImageSourceCreateWithURL(files[0], nil)!, 0, nil)!
let canvas = CGContext(data: nil, width: 1024, height: 1024, bitsPerComponent: 8, bytesPerRow: 0,
                       space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
canvas.draw(artwork, in: CGRect(x: 0, y: 0, width: 1024, height: 1024))
let icon = CGImageDestinationCreateWithURL(files[1], "public.png" as CFString, 1, nil)!
CGImageDestinationAddImage(icon, canvas.makeImage()!, nil)
precondition(CGImageDestinationFinalize(icon), "Couldn't save the icon")
