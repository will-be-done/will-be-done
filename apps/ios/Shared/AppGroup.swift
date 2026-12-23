import Foundation

/// Files the app and its extensions share through the App Group container.
enum AppGroup {
    static let id = "group.app.willbedone"

    static var container: URL {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: id)
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    }

    static var shareQueue: URL { container.appendingPathComponent("share-queue", isDirectory: true) }
    static var widgetFile: URL { container.appendingPathComponent("widget-today.json") }
}

/// Something shared from another app, waiting for the web app to turn it into a task.
struct SharedItem: Codable, Equatable {
    let id: String
    let title: String
    let text: String?
    let url: String?
    let sharedAt: Double
}

/// One file per item, so the extension and the app never write the same file.
enum ShareQueue {
    static func add(_ item: SharedItem, to dir: URL = AppGroup.shareQueue) throws {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(item)
        try data.write(to: dir.appendingPathComponent("\(item.id).json"), options: .atomic)
    }

    static func all(in dir: URL = AppGroup.shareQueue) -> [SharedItem] {
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "json" }
            .compactMap { try? JSONDecoder().decode(SharedItem.self, from: Data(contentsOf: $0)) }
            .sorted { $0.sharedAt < $1.sharedAt }
    }

    static func remove(ids: [String], in dir: URL = AppGroup.shareQueue) {
        for id in ids where ShareQueue.isSafeId(id) {
            try? FileManager.default.removeItem(at: dir.appendingPathComponent("\(id).json"))
        }
    }

    static func isSafeId(_ id: String) -> Bool {
        !id.isEmpty && id.count <= 64 && id.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" }
    }
}

/// What the Today widget draws, as the web app publishes it.
struct WidgetSnapshot: Codable, Equatable {
    struct Task: Codable, Equatable {
        let id: String
        let title: String
        let done: Bool
    }

    let date: String
    let spaceId: String
    let spaceName: String?
    let tasks: [Task]
    let total: Int
    let doneCount: Int
    let updatedAt: Double

    static func read(from file: URL = AppGroup.widgetFile) -> WidgetSnapshot? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(WidgetSnapshot.self, from: data)
    }
}

enum SharedTask {
    /// The first line of text becomes the title; a link with no text is its own title.
    static func make(text: String?, url: String?, now: Date = Date(), id: String = UUID().uuidString.lowercased()) -> SharedItem? {
        let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let link = url?.trimmingCharacters(in: .whitespacesAndNewlines)
        let firstLine = trimmed.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        let title = firstLine.isEmpty ? (link ?? "") : String(firstLine.prefix(500))
        guard !title.isEmpty else { return nil }
        let rest = trimmed.split(whereSeparator: \.isNewline).dropFirst().joined(separator: "\n")
        return SharedItem(
            id: id,
            title: title,
            text: rest.isEmpty ? nil : rest,
            url: link == title ? nil : link,
            sharedAt: now.timeIntervalSince1970 * 1000
        )
    }
}
