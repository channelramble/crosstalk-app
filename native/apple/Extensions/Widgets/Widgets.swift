import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

@main
struct CrosstalkWidgets: WidgetBundle {
    var body: some Widget {
        #if !CT_STANDALONE
        ChatWidget()
        NewChatControl()
        #endif
        ReplyWidget()
    }
}

#if !CT_STANDALONE
struct ChatWidget: Widget {
    struct Entry: TimelineEntry {
        var date = Date()
        let rows: [ChatPreview]
    }

    struct Provider: TimelineProvider {
        func placeholder(in context: Context) -> Entry {
            Entry(rows: [.init(room: "garden", machine: "", title: "Garden planner", status: "Working", waiting: false)])
        }
        func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
            completion(context.isPreview ? placeholder(in: context) : Entry(rows: ChatPreview.saved))
        }
        func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
            completion(Timeline(entries: [Entry(rows: ChatPreview.saved)], policy: .after(Date().addingTimeInterval(15 * 60))))
        }
    }

    struct Content: View {
        @Environment(\.widgetFamily) var family
        let entry: Entry
        var accessory: Bool { family == .accessoryRectangular || family == .accessoryInline }

        var body: some View {
            VStack(alignment: .leading, spacing: 6) {
                if !accessory {
                    HStack {
                        Text("Crosstalk").font(.headline)
                        Spacer()
                        Button(intent: NewChatIntent()) {
                            Label("New chat", systemImage: "square.and.pencil").labelStyle(.iconOnly)
                        }.buttonStyle(.plain)
                    }
                }
                if family == .accessoryRectangular {
                    Button(intent: NewChatIntent()) { Label("New chat", systemImage: "square.and.pencil") }
                        .buttonStyle(.plain)
                }
                if entry.rows.isEmpty {
                    Text("No chats waiting").font(.subheadline).foregroundStyle(.secondary)
                } else {
                    ForEach(entry.rows.prefix(accessory ? 1 : family == .systemSmall ? 2 : 3)) { row in
                        if let url = row.link {
                            Link(destination: url) {
                                HStack(spacing: 5) {
                                    Image(systemName: row.waiting ? "hand.raised.fill" : "ellipsis.bubble")
                                        .foregroundStyle(row.waiting ? Color.orange : Color.accentColor)
                                    Text(row.title).lineLimit(1)
                                    if family == .systemMedium {
                                        Spacer()
                                        Text(row.status).foregroundStyle(.secondary).lineLimit(1)
                                    }
                                }
                                .font(.subheadline)
                                .accessibilityLabel(row.title + ", " + row.status)
                            }
                        }
                    }
                    .privacySensitive()
                }
            }
            .containerBackground(.background, for: .widget)
            .widgetURL(entry.rows.first?.link ?? URL(string: "crosstalk://compose"))
        }
    }

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "CrosstalkChats", provider: Provider()) { Content(entry: $0) }
            .configurationDisplayName("Chats")
            .description("See chats that are working or waiting for you.")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline])
    }
}

#endif

struct ReplyWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ReplyActivity.self) { context in
            HStack(spacing: 12) {
                if context.isStale { Image(systemName: "clock") }
                else if context.state.waiting { Image(systemName: "hand.raised.fill").foregroundStyle(.orange) }
                else { ProgressView() }
                VStack(alignment: .leading) {
                    Text(context.attributes.chat.title).font(.headline).lineLimit(1).privacySensitive()
                    Text(context.isStale ? "Open Crosstalk for the latest" : context.state.status).foregroundStyle(.secondary)
                }
                Spacer()
            }
            .padding()
            .widgetURL(context.attributes.chat.link)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { Image(systemName: "bubble.left.and.bubble.right") }
                DynamicIslandExpandedRegion(.center) { Text(context.attributes.chat.title).lineLimit(1).privacySensitive() }
                DynamicIslandExpandedRegion(.bottom) { Text(context.isStale ? "Open Crosstalk for the latest" : context.state.status) }
            } compactLeading: {
                Image(systemName: "bubble.left.fill")
            } compactTrailing: {
                if context.isStale { Image(systemName: "clock") }
                else if context.state.waiting { Image(systemName: "hand.raised.fill") } else { ProgressView() }
            } minimal: {
                Image(systemName: context.isStale ? "clock" : (context.state.waiting ? "hand.raised.fill" : "bubble.left.fill"))
            }
            .widgetURL(context.attributes.chat.link)
        }
    }
}

#if !CT_STANDALONE
struct NewChatControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "CrosstalkNewChat") {
            ControlWidgetButton(action: NewChatIntent()) {
                Label("New Chat", systemImage: "square.and.pencil")
            }
        }
        .displayName("New Chat")
        .description("Choose an agent for a new Crosstalk conversation.")
    }
}
#endif
