import SwiftUI

// Decode only path geometry, never a document, URL, script or other SVG resources.
struct Outline {
    let path: Path
    let box: CGRect

    init?(_ source: String, box: String? = nil) {
        let bounds = (box ?? "0 0 24 24").split { $0.isWhitespace || $0 == "," }
        let values = bounds.compactMap { Double($0) }
        guard bounds.count == 4, values.count == 4, values.allSatisfy({ abs($0) <= 8192 }),
              values[2] >= 1, values[3] >= 1, source.utf8.count <= 16_384,
              let drawing = try? Reader(source).read(), !drawing.isEmpty else { return nil }
        self.box = CGRect(x: values[0], y: values[1], width: values[2], height: values[3])
        self.path = drawing
    }

    func fitted(_ rect: CGRect) -> Path {
        let scale = min(rect.width / box.width, rect.height / box.height)
        return path.applying(CGAffineTransform(a: scale, b: 0, c: 0, d: scale,
                                               tx: rect.midX - box.midX * scale, ty: rect.midY - box.midY * scale))
    }

    private final class Reader {
        enum Invalid: Error { case path }
        let input: Scanner
        var p = CGPoint.zero
        var path = Path()
        var relative = false

        init(_ source: String) {
            input = Scanner(string: source)
            input.charactersToBeSkipped = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ","))
            input.locale = Locale(identifier: "en_US_POSIX")
        }

        func number() throws -> CGFloat {
            guard let value = input.scanDouble(), abs(value) <= 8192 else { throw Invalid.path }
            return value
        }

        func point() throws -> CGPoint {
            let point = CGPoint(x: try number(), y: try number())
            return relative ? CGPoint(x: point.x + p.x, y: point.y + p.y) : point
        }

        func flag() throws -> Bool {
            if input.scanString("0") != nil { return false }
            if input.scanString("1") != nil { return true }
            throw Invalid.path
        }

        func read() throws -> Path {
            var cmd = "", last = "", control = CGPoint.zero
            for _ in 0..<2048 {
                if input.isAtEnd { return path }
                let index = input.currentIndex
                if let op = input.scanCharacter(), op.isLetter {
                    cmd = op.uppercased()
                    relative = String(op) != cmd
                } else { input.currentIndex = index }
                if last.isEmpty && cmd != "M" { throw Invalid.path }
                let reflection = CGPoint(x: 2 * p.x - control.x, y: 2 * p.y - control.y)
                switch cmd {
                case "M": path.move(to: try point())
                case "L": path.addLine(to: try point())
                case "H": path.addLine(to: CGPoint(x: try number() + (relative ? p.x : 0), y: p.y))
                case "V": path.addLine(to: CGPoint(x: p.x, y: try number() + (relative ? p.y : 0)))
                case "C", "S":
                    let start = cmd == "C" ? try point() : (["C", "S"].contains(last) ? reflection : p)
                    control = try point()
                    path.addCurve(to: try point(), control1: start, control2: control)
                case "Q", "T":
                    control = cmd == "Q" ? try point() : (["Q", "T"].contains(last) ? reflection : p)
                    path.addQuadCurve(to: try point(), control: control)
                case "A": try arc()
                case "Z": path.closeSubpath()
                default: throw Invalid.path
                }
                guard let end = path.currentPoint, abs(end.x) < 16384, abs(end.y) < 16384 else { throw Invalid.path }
                p = end
                last = cmd
                if cmd == "M" { cmd = "L" }
                if cmd == "Z" { cmd = "" }
            }
            throw Invalid.path
        }

        // SVG arcs give the endpoint, radii and sweep. Resolve the ellipse center in its rotated coordinates.
        func arc() throws {
            var rx = abs(try number()), ry = abs(try number())
            let angle = try number() * .pi / 180
            let large = try flag(), sweep = try flag()
            let end = try point()
            guard end != p else { return }
            guard rx > 0.00001, ry > 0.00001 else { path.addLine(to: end); return }
            let c = cos(angle), s = sin(angle)
            let dx = (p.x - end.x) / 2, dy = (p.y - end.y) / 2
            let x = c * dx + s * dy, y = -s * dx + c * dy
            let scale = max(1, hypot(x / rx, y / ry))
            rx *= scale
            ry *= scale
            guard rx < 16384, ry < 16384 else { throw Invalid.path }
            let u = x / rx, v = y / ry
            let length = hypot(u, v)
            guard length > 0.0000001 else { path.addLine(to: end); return }
            let factor = (large == sweep ? -1.0 : 1.0) * sqrt(max(0, 1 - length * length)) / length
            let cx = factor * v, cy = -factor * u
            let a = atan2(v - cy, u - cx)
            var delta = atan2(-v - cy, -u - cx) - a
            if sweep && delta < 0 { delta += 2 * .pi }
            if !sweep && delta > 0 { delta -= 2 * .pi }
            let matrix = CGAffineTransform(a: rx * c, b: rx * s, c: -ry * s, d: ry * c,
                                           tx: (p.x + end.x) / 2 + rx * cx * c - ry * cy * s,
                                           ty: (p.y + end.y) / 2 + rx * cx * s + ry * cy * c)
            path.addRelativeArc(center: .zero, radius: 1, startAngle: .radians(a), delta: .radians(delta), transform: matrix)
        }
    }
}

@MainActor private final class ShapeCache {
    static let shared = ShapeCache()
    private let cache = NSCache<NSString, Entry>()
    private class Entry: NSObject {
        let outline: Outline?
        init(_ outline: Outline?) { self.outline = outline }
    }
    init() { cache.countLimit = 128 }
    func outline(path: String?, box: String? = nil) -> Outline? {
        guard let path, path.utf8.count <= 16_384, (box?.utf8.count ?? 0) < 128 else { return nil }
        let key = ((box ?? "") + "|" + path) as NSString
        if let hit = cache.object(forKey: key) { return hit.outline }
        let entry = Entry(Outline(path, box: box))
        cache.setObject(entry, forKey: key)
        return entry.outline
    }
}

public struct AgentAvatar: View {
    private let marks: [Mark]
    private let size: CGFloat

    public init(row: Row, size: CGFloat) {
        marks = row.marks ?? (row.mark.map { [$0] } ?? [])
        self.size = size
    }

    public var body: some View {
        ZStack {
            if marks.count > 1 {
                face(marks[1]).frame(width: size * 0.72, height: size * 0.72).offset(x: size * 0.13, y: -size * 0.13)
                face(marks[0]).frame(width: size * 0.72, height: size * 0.72)
                    .overlay(Circle().stroke(.background, lineWidth: 1.5)).offset(x: -size * 0.13, y: size * 0.13)
            } else { face(marks.first) }
        }
        .frame(width: size, height: size)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(marks.map(\.label).joined(separator: ", "))
    }

    private func face(_ mark: Mark?) -> some View {
        let fill = mark?.color.flatMap(Color.init(crosstalk:)) ?? .accentColor
        return Circle().fill(fill).overlay {
            if let outline = ShapeCache.shared.outline(path: mark?.path, box: mark?.box) {
                GeometryReader { proxy in
                    let inset = proxy.size.width * 0.21
                    outline.fitted(CGRect(origin: .zero, size: proxy.size).insetBy(dx: inset, dy: inset))
                        .fill(.white, style: FillStyle(eoFill: true))
                }
            } else {
                Image(systemName: mark?.name == "group" ? "person.2.fill" : "bubble.left.and.bubble.right.fill")
                    .font(.system(size: size * 0.4)).foregroundStyle(.white)
            }
        }
    }
}

public extension Color {
    init?(crosstalk value: String) {
        guard value.hasPrefix("#"), value.count == 7, let number = UInt32(value.dropFirst(), radix: 16) else { return nil }
        self.init(.sRGB, red: Double(number >> 16) / 255, green: Double((number >> 8) & 255) / 255, blue: Double(number & 255) / 255)
    }
}

public struct ActionSymbol: View {
    let item: Item
    let size: CGFloat
    public init(_ item: Item, size: CGFloat = 18) { self.item = item; self.size = size }

    public var body: some View {
        if item.symbolName == "circle.dashed", let shape = ShapeCache.shared.outline(path: item.icon?.path) {
            shape.fitted(CGRect(x: 0, y: 0, width: size, height: size))
                .stroke(style: StrokeStyle(lineWidth: size / 12, lineCap: .round, lineJoin: .round))
                .frame(width: size, height: size)
                .accessibilityHidden(true)
        } else { Image(systemName: item.symbolName) }
    }
}
