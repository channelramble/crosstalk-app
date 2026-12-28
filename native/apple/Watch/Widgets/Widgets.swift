import SwiftUI
import WidgetKit

/// On the watch face and in the Smart Stack: how many chats wait for you, how many work, and the one to look at first.
@main
struct CrosstalkWatchWidgets: WidgetBundle {
    var body: some Widget { ChatsWidget() }
}

struct ChatsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "chats", provider: Provider()) { entry in
            ChatsGlance(entry: entry).containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("Chats")
        .description("What needs you, and what's working.")
        .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryInline, .accessoryRectangular])
    }
}

struct Entry: TimelineEntry {
    let date: Date
    let glance: Glance
    /// False on a watch that knows no computer yet.
    var known = true
    var relevance: TimelineEntryRelevance? { glance.needs > 0 ? .init(score: 100, duration: 3600) : glance.working > 0 ? .init(score: 40, duration: 900) : .init(score: 0) }
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry(date: .now, glance: .example) }

    func getSnapshot(in context: Context, completion: @escaping @Sendable (Entry) -> Void) {
        let lists: [String: ChatList] = Shelf.read("lists") ?? [:]
        completion(Entry(date: .now, glance: lists.isEmpty && context.isPreview ? .example : Glance(lists), known: context.isPreview || Shelf.kept?.computers.isEmpty == false))
    }

    func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<Entry>) -> Void) {
        Task {
            var lists: [String: ChatList] = Shelf.read("lists") ?? [:]
            let computers = Shelf.kept?.computers ?? []
            // On its own the watch asks a computer here only through its entrance: the iPhone answers the app alone.
            await withTaskGroup(of: (String, ChatList?).self) { group in
                for computer in computers where computer.door != nil {
                    group.addTask { (computer.id, try? await Courier.shared.ask(Asked(do: "chats"), computer, ChatList.self, limit: 12).value) }
                }
                for await (id, list) in group { if let list { lists[id] = list } }
            }
            let known = Set(computers.map(\.id))
            let glance = Glance(lists.filter { known.contains($0.key) }), now = Date.now
            // What's worded by its age stays true in between.
            let entries = [0, 5, 10, 20, 30, 45].map { Entry(date: now.addingTimeInterval($0 * 60), glance: glance, known: !computers.isEmpty) }
            completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(glance.needs + glance.working > 0 ? 15 * 60 : 30 * 60))))
        }
    }
}

struct ChatsGlance: View {
    let entry: Entry
    @Environment(\.widgetFamily) private var family
    private var glance: Glance { entry.glance }

    var body: some View {
        content.widgetURL(place)
    }

    /// The chat that's said first, where one waits or works; the list otherwise.
    private var place: URL? {
        guard let chat = glance.first, chat.state != nil, let computer = glance.computer, glance.needs < 2 else { return URL(string: "crosstalk-watch://chats") }
        return URL(string: "crosstalk-watch://chat/\(computer)/\(chat.id)")
    }

    private var symbol: String { glance.needs > 0 ? "hand.raised.fill" : glance.working > 0 ? "ellipsis.bubble.fill" : "bubble.left.and.bubble.right.fill" }
    private var tint: Color { glance.needs > 0 ? Look.warn : glance.working > 0 ? Look.accent : Look.ink2 }
    private var count: Int { glance.needs > 0 ? glance.needs : glance.working }
    private var words: String { glance.words.isEmpty ? (entry.known ? "All quiet" : "Open Crosstalk") : glance.words }

    @ViewBuilder private var content: some View {
        switch family {
        case .accessoryInline: Label(words, systemImage: symbol)
        case .accessoryCorner:
            Group { if count > 0 { Text("\(count)").font(.title.weight(.semibold)) } else { Image(systemName: symbol).font(.title3) } }
                .foregroundStyle(tint).widgetAccentable()
                .widgetLabel(words)
        case .accessoryRectangular: rectangle
        default:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: -1) {
                    Image(systemName: symbol).font(count > 0 ? .caption2 : .title3)
                    if count > 0 { Text("\(count)").font(.title3.weight(.semibold)).monospacedDigit() }
                }
                .foregroundStyle(tint).widgetAccentable()
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Crosstalk: " + words)
        }
    }

    @ViewBuilder private var rectangle: some View {
        if let chat = glance.first {
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    AgentTile(Look.agent(chat.agents.first), size: 15).widgetAccentable()
                    Text(chat.title).font(.headline).lineLimit(1)
                }
                Text(chat.words(entry.date)).font(.body).foregroundStyle(chat.tint).lineLimit(1).widgetAccentable()
                Text(chat.state == nil ? "All quiet" : words).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        } else {
            Label(words, systemImage: symbol).font(.headline).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
