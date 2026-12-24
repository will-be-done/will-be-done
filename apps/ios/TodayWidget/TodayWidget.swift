import SwiftUI
import WidgetKit

@main
struct TodayWidgetBundle: WidgetBundle {
    var body: some Widget { TodayWidget() }
}

struct TodayEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot?
}

struct TodayProvider: TimelineProvider {
    func placeholder(in context: Context) -> TodayEntry {
        TodayEntry(date: Date(), snapshot: WidgetSnapshot(
            date: "", spaceId: "", spaceName: nil,
            tasks: [.init(id: "1", title: "Plan the week", done: false), .init(id: "2", title: "Call the bank", done: true)],
            total: 2, doneCount: 1, updatedAt: 0))
    }

    func getSnapshot(in context: Context, completion: @escaping (TodayEntry) -> Void) {
        completion(TodayEntry(date: Date(), snapshot: WidgetSnapshot.read() ?? placeholder(in: context).snapshot))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TodayEntry>) -> Void) {
        // The app reloads the timeline whenever it publishes; midnight makes yesterday's list stale.
        let calendar = Calendar.current
        let midnight = calendar.dateInterval(of: .day, for: Date())?.end
            ?? calendar.startOfDay(for: calendar.date(byAdding: .day, value: 1, to: Date())!)
        completion(Timeline(entries: [TodayEntry(date: Date(), snapshot: WidgetSnapshot.read())], policy: .after(midnight)))
    }
}

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "TodayWidget", provider: TodayProvider()) { entry in
            TodayWidgetView(entry: entry)
                .containerBackground(Color(red: 0.04, green: 0.04, blue: 0.06), for: .widget)
        }
        .configurationDisplayName("Today")
        .description("Today's tasks.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct TodayWidgetView: View {
    let entry: TodayEntry
    @Environment(\.widgetFamily) private var family

    private var limit: Int {
        switch family {
        case .systemSmall: 4
        case .systemMedium: 4
        default: 10
        }
    }

    /// Yesterday's snapshot says nothing about today.
    private var snapshot: WidgetSnapshot? {
        guard let snapshot = entry.snapshot, snapshot.date == TodayWidgetView.today(entry.date) else { return nil }
        return snapshot
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Today").font(.headline).foregroundStyle(.white)
                Spacer()
                if let snapshot, snapshot.total > 0 {
                    Text("\(snapshot.doneCount)/\(snapshot.total)").font(.caption).foregroundStyle(.secondary)
                }
            }
            if let snapshot {
                let todo = snapshot.tasks.filter { !$0.done }
                if todo.isEmpty {
                    Spacer()
                    Text(snapshot.total == 0 ? "Nothing planned" : "All done").font(.subheadline).foregroundStyle(.secondary)
                    Spacer()
                } else {
                    ForEach(todo.prefix(limit), id: \.id) { task in
                        Link(destination: TodayWidgetView.link("/spaces/\(snapshot.spaceId)/tasks/\(task.id)")) {
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Image(systemName: "circle").font(.caption2).foregroundStyle(.secondary)
                                Text(task.title).font(.subheadline).foregroundStyle(.white).lineLimit(1)
                            }
                        }
                    }
                    // The snapshot lists at most 20 tasks; the totals count them all.
                    let more = snapshot.total - snapshot.doneCount - min(todo.count, limit)
                    if more > 0 {
                        Text("+\(more) more").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
            } else {
                Spacer()
                Text("Open Will Be Done to see today's tasks.").font(.caption).foregroundStyle(.secondary)
                Spacer()
            }
        }
        .widgetURL(snapshot.map { TodayWidgetView.link("/spaces/\($0.spaceId)/dates") })
    }

    static func link(_ path: String) -> URL {
        var parts = URLComponents()
        parts.scheme = "willbedone"
        parts.host = "open"
        parts.queryItems = [URLQueryItem(name: "path", value: path)]
        return parts.url!
    }

    static func today(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd"
        return formatter.string(from: date)
    }
}
