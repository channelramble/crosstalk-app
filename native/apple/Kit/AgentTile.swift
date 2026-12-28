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

/// Keeps the shapes already read: a list draws the same few marks again and again.
@MainActor final class ShapeCache {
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

/// An agent's picture as the web app draws it: its mark in its own colour, on a tile with a trace of that colour and a
/// thin line of it round the edge. Every Crosstalk app, widget and watch face shows this one.
public struct AgentTile: View {
    public struct Paint: Sendable, Equatable {
        public let ink, fill, edge: Color
        public init(ink: Color, fill: Color, edge: Color) { self.ink = ink; self.fill = fill; self.edge = edge }
    }
    /// The agents' own marks, for the places a page can't send them to: a widget, a Live Activity, the watch.
    public enum Agent: String, Sendable, Codable, Hashable {
        case claude, codex, other
        var path: String? {
            switch self {
            case .claude: Self.claudePath
            case .codex: Self.codexPath
            case .other: nil
            }
        }
        /// On black, as the web app's own dark look has them.
        var paint: Paint {
            switch self {
            case .claude: Paint(ink: Color(tile: 0xFF9268), fill: Color(tile: 0x3B2B28), edge: Color(tile: 0x9D594B))
            case .codex: Paint(ink: Color(tile: 0x00E0A8), fill: Color(tile: 0x19322E), edge: Color(tile: 0x147159))
            case .other: Paint(ink: Color(tile: 0xB9C4FF), fill: Color(tile: 0x262A3F), edge: Color(tile: 0x5661A8))
            }
        }
        private static let claudePath = "M 4.709 15.955 l 4.72 -2.647 .08 -.23 -.08 -.128 H 9.2 l -.79 -.048 -2.698 -.073 -2.339 -.097 -2.266 -.122 -.571 -.121 L 0 11.784 l .055 -.352 .48 -.321 .686 .06 1.52 .103 2.278 .158 1.652 .097 2.449 .255 h .389 l .055 -.157 -.134 -.098 -.103 -.097 -2.358 -1.596 -2.552 -1.688 -1.336 -.972 -.724 -.491 -.364 -.462 -.158 -1.008 .656 -.722 .881 .06 .225 .061 .893 .686 1.908 1.476 2.491 1.833 .365 .304 .145 -.103 .019 -.073 -.164 -.274 -1.355 -2.446 -1.446 -2.49 -.644 -1.032 -.17 -.619 a 2.97 2.97 0 0 1 -.104 -.729 L 6.283 .134 6.696 0 l .996 .134 .42 .364 .62 1.414 1.002 2.229 1.555 3.03 .456 .898 .243 .832 .091 .255 h .158 V 9.01 l .128 -1.706 .237 -2.095 .23 -2.695 .08 -.76 .376 -.91 .747 -.492 .584 .28 .48 .685 -.067 .444 -.286 1.851 -.559 2.903 -.364 1.942 h .212 l .243 -.242 .985 -1.306 1.652 -2.064 .73 -.82 .85 -.904 .547 -.431 h 1.033 l .76 1.129 -.34 1.166 -1.064 1.347 -.881 1.142 -1.264 1.7 -.79 1.36 .073 .11 .188 -.02 2.856 -.606 1.543 -.28 1.841 -.315 .833 .388 .091 .395 -.328 .807 -1.969 .486 -2.309 .462 -3.439 .813 -.042 .03 .049 .061 1.549 .146 .662 .036 h 1.622 l 3.02 .225 .79 .522 .474 .638 -.079 .485 -1.215 .62 -1.64 -.389 -3.829 -.91 -1.312 -.329 h -.182 v .11 l 1.093 1.068 2.006 1.81 2.509 2.33 .127 .578 -.322 .455 -.34 -.049 -2.205 -1.657 -.851 -.747 -1.926 -1.62 h -.128 v .17 l .444 .649 2.345 3.521 .122 1.08 -.17 .353 -.608 .213 -.668 -.122 -1.374 -1.925 -1.415 -2.167 -1.143 -1.943 -.14 .08 -.674 7.254 -.316 .37 -.729 .28 -.607 -.461 -.322 -.747 .322 -1.476 .389 -1.924 .315 -1.53 .286 -1.9 .17 -.632 -.012 -.042 -.14 .018 -1.434 1.967 -2.18 2.945 -1.726 1.845 -.414 .164 -.717 -.37 .067 -.662 .401 -.589 2.388 -3.036 1.44 -1.882 .93 -1.086 -.006 -.158 h -.055 L 4.132 18.56 l -1.13 .146 -.487 -.456 .061 -.746 .231 -.243 1.908 -1.312 -.006 .006 z"
        private static let codexPath = "M 8.086 .457 a 6.105 6.105 0 0 1 3.046 -.415 c 1.333 .153 2.521 .72 3.564 1.7 a .117 .117 0 0 0 .107 .029 c 1.408 -.346 2.762 -.224 4.061 .366 l .063 .03 .154 .076 c 1.357 .703 2.33 1.77 2.918 3.198 .278 .679 .418 1.388 .421 2.126 a 5.655 5.655 0 0 1 -.18 1.631 .167 .167 0 0 0 .04 .155 5.982 5.982 0 0 1 1.578 2.891 c .385 1.901 -.01 3.615 -1.183 5.14 l -.182 .22 a 6.063 6.063 0 0 1 -2.934 1.851 .162 .162 0 0 0 -.108 .102 c -.255 .736 -.511 1.364 -.987 1.992 -1.199 1.582 -2.962 2.462 -4.948 2.451 -1.583 -.008 -2.986 -.587 -4.21 -1.736 a .145 .145 0 0 0 -.14 -.032 c -.518 .167 -1.04 .191 -1.604 .185 a 5.924 5.924 0 0 1 -2.595 -.622 6.058 6.058 0 0 1 -2.146 -1.781 c -.203 -.269 -.404 -.522 -.551 -.821 a 7.74 7.74 0 0 1 -.495 -1.283 6.11 6.11 0 0 1 -.017 -3.064 .166 .166 0 0 0 .008 -.074 .115 .115 0 0 0 -.037 -.064 5.958 5.958 0 0 1 -1.38 -2.202 5.196 5.196 0 0 1 -.333 -1.589 6.915 6.915 0 0 1 .188 -2.132 c .45 -1.484 1.309 -2.648 2.577 -3.493 .282 -.188 .55 -.334 .802 -.438 .286 -.12 .573 -.22 .861 -.304 a .129 .129 0 0 0 .087 -.087 A 6.016 6.016 0 0 1 5.635 2.31 C 6.315 1.464 7.132 .846 8.086 .457 z m -.804 7.85 a .848 .848 0 0 0 -1.473 .842 l 1.694 2.965 -1.688 2.848 a .849 .849 0 0 0 1.46 .864 l 1.94 -3.272 a .849 .849 0 0 0 .007 -.854 l -1.94 -3.393 z m 5.446 6.24 a .849 .849 0 0 0 0 1.695 h 4.848 a .849 .849 0 0 0 0 -1.696 h -4.848 z"
    }

    private let path, box, symbol: String?
    private let paint: Paint
    private let size: CGFloat

    public init(path: String?, box: String?, symbol: String? = nil, paint: Paint, size: CGFloat) {
        self.path = path; self.box = box; self.symbol = symbol; self.paint = paint; self.size = size
    }
    public init(_ agent: Agent, size: CGFloat) {
        self.init(path: agent.path, box: nil, symbol: "person.2.fill", paint: agent.paint, size: size)
    }

    public var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.3, style: .continuous)
        shape.fill(paint.fill)
            .overlay { shape.strokeBorder(paint.edge, lineWidth: max(1, size / 22)) }
            .overlay {
                if let outline = ShapeCache.shared.outline(path: path, box: box) {
                    let side = size * 0.56
                    outline.fitted(CGRect(x: 0, y: 0, width: side, height: side))
                        .fill(paint.ink, style: FillStyle(eoFill: true))
                        .frame(width: side, height: side)
                } else {
                    Image(systemName: symbol ?? "bubble.left.and.bubble.right.fill")
                        .font(.system(size: size * 0.42)).foregroundStyle(paint.ink)
                }
            }
            .frame(width: size, height: size)
    }
}

extension Color {
    init(tile value: UInt32) {
        self.init(.sRGB, red: Double(value >> 16) / 255, green: Double((value >> 8) & 255) / 255, blue: Double(value & 255) / 255)
    }
}
