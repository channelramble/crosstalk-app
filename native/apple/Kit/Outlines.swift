import SwiftUI

/// The picture of a chat: its agent's tile, or the first two of a group's. `dot`: its state, on the picture's corner.
public struct AgentAvatar: View {
    @Environment(\.colorScheme) private var scheme
    private let marks: [Mark]
    private let size: CGFloat
    private let dot, ground: Color?

    public init(row: Row, size: CGFloat, ground: Color? = nil) {
        self.init(marks: row.marks ?? (row.mark.map { [$0] } ?? []), size: size, ground: ground)
    }
    public init(marks: [Mark], size: CGFloat, dot: Color? = nil, ground: Color? = nil) {
        self.marks = marks
        self.size = size
        self.dot = dot
        self.ground = ground
    }

    public var body: some View {
        ZStack {
            if marks.count > 1 {
                let part = size * 0.7, step = size * 0.15
                tile(marks[1], part).offset(x: step, y: -step)
                tile(marks[0], part)
                    .background { RoundedRectangle(cornerRadius: part * 0.3 + 2, style: .continuous).fill(back).padding(-2) }
                    .offset(x: -step, y: step)
            } else { tile(marks.first, size) }
        }
        .frame(width: size, height: size)
        .overlay(alignment: .bottomTrailing) {
            if let dot {
                let side = max(9, size * 0.3)
                Circle().fill(dot).frame(width: side, height: side)
                    .padding(2).background(back, in: Circle()).offset(x: side * 0.4, y: side * 0.4)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(marks.map(\.label).joined(separator: ", "))
    }

    private var back: Color { ground ?? (scheme == .dark ? .black : .white) }

    private func tile(_ mark: Mark?, _ size: CGFloat) -> some View {
        AgentTile(path: mark?.path, box: mark?.box, symbol: mark?.name == "group" ? "person.2.fill" : nil,
                  paint: mark?.paint(dark: scheme == .dark) ?? AgentTile.Agent.other.paint, size: size)
    }
}

extension Mark {
    /// The page works the colours out for the look that's on. A page from before it did sends the agent's plain colour.
    func paint(dark: Bool) -> AgentTile.Paint {
        if let tile, let ink = Color(crosstalk: tile.ink), let fill = Color(crosstalk: tile.fill), let edge = Color(crosstalk: tile.edge) {
            return .init(ink: ink, fill: fill, edge: edge)
        }
        if dark, let agent = AgentTile.Agent(rawValue: name), agent != .other { return agent.paint }
        let own = color.flatMap(Color.init(crosstalk:)) ?? .accentColor
        return dark ? .init(ink: own.mix(with: .white, by: 0.28), fill: Color(tile: 0x1B1B1E).mix(with: own, by: 0.17), edge: own.opacity(0.6))
            : .init(ink: own.mix(with: .black, by: 0.22), fill: Color.white.mix(with: own, by: 0.12), edge: own.opacity(0.55))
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
