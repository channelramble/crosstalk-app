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
        WorkWidget()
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

/// One line on the Lock Screen, two small symbols in the Dynamic Island.
struct WorkWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WorkActivity.self) { context in
            WorkLine(work: Work(context))
                .activityBackgroundTint(nil)
                .widgetURL(Work(context).link)
        } dynamicIsland: { context in
            let work = Work(context)
            return DynamicIsland {
                // The words are below the camera: the picture and the clock line up with them, not with it.
                DynamicIslandExpandedRegion(.leading) { AgentTile(work.agent, size: 34).padding(.leading, 4).frame(maxHeight: .infinity, alignment: .bottom) }
                DynamicIslandExpandedRegion(.trailing) { WorkClock(work: work).font(.subheadline).fixedSize().padding(.trailing, 4).frame(height: 34).frame(maxHeight: .infinity, alignment: .bottom) }
                DynamicIslandExpandedRegion(.center) {
                    VStack(alignment: .leading, spacing: 0) {
                        Text(work.title).font(.subheadline.weight(.semibold)).privacySensitive()
                        Text(work.words).font(.caption).foregroundStyle(work.tint)
                    }
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } compactLeading: {
                AgentTile(work.agent, size: 21)
            } compactTrailing: {
                WorkMark(work: work, size: 15)
            } minimal: {
                if work.waiting { WorkMark(work: work, size: 15) } else { AgentTile(work.agent, size: 21) }
            }
            .keylineTint(work.tint)
            .widgetURL(work.link)
        }
        .supplementalActivityFamilies([.small])
    }
}

/// What the activity shows, with the chat's name from this phone.
private struct Work {
    let agent: AgentTile.Agent
    let title, words: String
    let waiting, stale: Bool
    let since: Date?
    let more: Int
    let link: URL?

    init(_ context: ActivityViewContext<WorkActivity>) {
        let state = context.state, machine = context.attributes.machine
        agent = .init(rawValue: state.agent) ?? .other
        title = state.title ?? ChatNames.title(room: state.room, machine: machine) ?? "Crosstalk"
        waiting = state.waiting
        stale = context.isStale
        since = state.since > 0 ? Date(timeIntervalSince1970: state.since) : nil
        more = state.more
        link = ChatPreview.link(room: state.room, machine: machine)
        let what = state.waiting ? "Needs your OK" : "Working"
        words = stale ? "Open for the latest" : more > 0 ? "\(what) · \(more) more" : what
    }
    /// The web app's orange and blue.
    var tint: Color { stale ? .secondary : waiting ? Color(tile: 0xFFA73A) : Color(tile: 0x3D95FF) }
}

private struct WorkLine: View {
    let work: Work
    @Environment(\.activityFamily) private var family

    var body: some View {
        if family == .small {
            // The watch's Smart Stack.
            HStack(spacing: 8) {
                AgentTile(work.agent, size: 28)
                VStack(alignment: .leading, spacing: 0) {
                    Text(work.title).font(.headline).privacySensitive()
                    Text(work.words).font(.footnote).foregroundStyle(work.tint)
                }
                .lineLimit(1)
                Spacer(minLength: 0)
            }
        } else {
            HStack(spacing: 10) {
                AgentTile(work.agent, size: 26)
                Text(work.title).font(.subheadline.weight(.semibold)).lineLimit(1).privacySensitive()
                Spacer(minLength: 4)
                HStack(spacing: 5) {
                    WorkMark(work: work, size: 12)
                    Text(work.words).font(.footnote).foregroundStyle(work.waiting || work.stale ? work.tint : .secondary)
                }
                .lineLimit(1).fixedSize()
            }
            .padding(.horizontal, 14).padding(.vertical, 9)
        }
    }
}

/// How long it has been at work, in the space such a time takes: the clock itself would take all there is, and the
/// island gives the picture on its other side as much. Past the hour before the next change, it's drawn smaller.
private struct WorkClock: View {
    let work: Work
    var body: some View {
        if let since = work.since, !work.stale {
            Text(since.timeIntervalSinceNow > -3600 ? "00:00" : "0:00:00").hidden()
                .overlay(alignment: .trailing) {
                    Text(timerInterval: since...since.addingTimeInterval(8 * 3600), countsDown: false)
                        .multilineTextAlignment(.trailing).minimumScaleFactor(0.5).lineLimit(1).foregroundStyle(.secondary)
                }
                .monospacedDigit()
        }
    }
}

/// The state in one symbol: a hand for a question, a ring for work, how many when it's several.
private struct WorkMark: View {
    let work: Work
    let size: CGFloat
    var body: some View {
        Group {
            if work.stale { Image(systemName: "clock").resizable().scaledToFit() }
            else if work.waiting { Image(systemName: "hand.raised.fill").resizable().scaledToFit() }
            else { Circle().trim(from: 0.1, to: 0.85).stroke(style: StrokeStyle(lineWidth: size / 6, lineCap: .round)).padding(size / 12) }
        }
        .foregroundStyle(work.tint)
        .frame(width: size, height: size)
        .accessibilityLabel(work.words)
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
