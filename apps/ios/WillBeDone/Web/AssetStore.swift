import CryptoKit
import Foundation

/// `shell-manifest.json`, written by the web build next to `index.html`.
struct ShellManifest: Codable, Equatable {
    struct File: Codable, Equatable {
        let path: String
        let sha256: String
        let size: Int
    }

    let buildId: String
    let files: [File]

    static let path = "shell-manifest.json"

    /// Rejects anything that could write outside the build folder.
    func validate() throws {
        guard ShellManifest.isSafeName(buildId) else { throw AssetError.invalidManifest("build id") }
        guard files.contains(where: { $0.path == "index.html" }) else { throw AssetError.invalidManifest("no index.html") }
        for file in files {
            guard ShellManifest.isSafePath(file.path) else { throw AssetError.invalidManifest(file.path) }
            guard file.sha256.count == 64, file.sha256.allSatisfy(\.isHexDigit) else {
                throw AssetError.invalidManifest(file.path)
            }
        }
    }

    static func isSafeName(_ name: String) -> Bool {
        !name.isEmpty && name.count <= 128 && name.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" || $0 == "." }
            && name != "." && name != ".."
    }

    static func isSafePath(_ path: String) -> Bool {
        guard !path.isEmpty, !path.hasPrefix("/"), !path.contains("\\") else { return false }
        return path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy { part in
            !part.isEmpty && part != "." && part != ".."
        }
    }
}

enum AssetError: LocalizedError, Equatable {
    case invalidManifest(String)
    case badStatus(String, Int)
    case checksum(String)

    var errorDescription: String? {
        switch self {
        case let .invalidManifest(what): "The server sent an invalid app manifest (\(what))."
        case let .badStatus(path, status): "The server answered \(status) for \(path)."
        case let .checksum(path): "\(path) did not match the app manifest."
        }
    }
}

/// The web app builds downloaded from one server. A build becomes current only after every
/// file arrived and matched its checksum, so the app never runs a partial build.
final class AssetStore {
    let server: Server
    let root: URL
    private let fetch: (URL) async throws -> (Data, Int)
    private let fileManager = FileManager.default

    init(server: Server, root: URL? = nil, fetch: ((URL) async throws -> (Data, Int))? = nil) {
        self.server = server
        self.root = root ?? AssetStore.defaultRoot.appendingPathComponent(server.key, isDirectory: true)
        self.fetch = fetch ?? AssetStore.download
    }

    static var defaultRoot: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("web", isDirectory: true)
    }

    var buildsDir: URL { root.appendingPathComponent("builds", isDirectory: true) }
    var runtimeCacheDir: URL { root.appendingPathComponent("runtime", isDirectory: true) }
    private var currentFile: URL { root.appendingPathComponent("current") }

    var currentBuildId: String? {
        guard let data = try? Data(contentsOf: currentFile),
              let id = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
              ShellManifest.isSafeName(id),
              fileManager.fileExists(atPath: buildDir(id).appendingPathComponent("index.html").path)
        else { return nil }
        return id
    }

    var currentBuildDir: URL? { currentBuildId.map(buildDir) }

    func buildDir(_ id: String) -> URL { buildsDir.appendingPathComponent(id, isDirectory: true) }

    /// Downloads the server's build if it differs from the current one. Returns the new
    /// build's id, or nil when the current build is already the server's.
    @discardableResult
    func update() async throws -> String? {
        let (data, status) = try await fetch(server.origin.appendingPathComponent(ShellManifest.path))
        guard status == 200 else { throw AssetError.badStatus(ShellManifest.path, status) }
        let manifest = try JSONDecoder().decode(ShellManifest.self, from: data)
        try manifest.validate()
        let previous = currentBuildId
        if previous == manifest.buildId { return nil }

        let target = buildDir(manifest.buildId)
        if !fileManager.fileExists(atPath: target.appendingPathComponent("index.html").path) {
            try await install(manifest, reusing: previous.map(buildDir))
        }
        try fileManager.createDirectory(at: root, withIntermediateDirectories: true)
        try Data(manifest.buildId.utf8).write(to: currentFile, options: .atomic)
        return manifest.buildId
    }

    private func install(_ manifest: ShellManifest, reusing previous: URL?) async throws {
        let staging = buildsDir.appendingPathComponent("\(manifest.buildId).partial", isDirectory: true)
        try? fileManager.removeItem(at: staging)
        try fileManager.createDirectory(at: staging, withIntermediateDirectories: true)
        defer { try? fileManager.removeItem(at: staging) }

        let oldHashes = previous.flatMap { try? Data(contentsOf: $0.appendingPathComponent(ShellManifest.path)) }
            .flatMap { try? JSONDecoder().decode(ShellManifest.self, from: $0) }
            .map { Dictionary($0.files.map { ($0.path, $0.sha256) }, uniquingKeysWith: { a, _ in a }) } ?? [:]

        var pending: [ShellManifest.File] = []
        for file in manifest.files {
            let destination = staging.appendingPathComponent(file.path)
            if let previous, oldHashes[file.path] == file.sha256,
               (try? copy(previous.appendingPathComponent(file.path), to: destination)) != nil {
                continue
            }
            pending.append(file)
        }

        try await withThrowingTaskGroup(of: Void.self) { group in
            var iterator = pending.makeIterator()
            func next() -> Bool {
                guard let file = iterator.next() else { return false }
                group.addTask { try await self.downloadFile(file, into: staging) }
                return true
            }
            for _ in 0..<6 { if !next() { break } }
            while try await group.next() != nil { _ = next() }
        }

        let manifestData = try JSONEncoder().encode(manifest)
        try manifestData.write(to: staging.appendingPathComponent(ShellManifest.path))
        try fileManager.createDirectory(at: buildsDir, withIntermediateDirectories: true)
        let target = buildDir(manifest.buildId)
        try? fileManager.removeItem(at: target)
        try fileManager.moveItem(at: staging, to: target)
    }

    private func downloadFile(_ file: ShellManifest.File, into staging: URL) async throws {
        let (data, status) = try await fetch(server.origin.appendingPathComponent(file.path))
        guard status == 200 else { throw AssetError.badStatus(file.path, status) }
        guard AssetStore.sha256(data) == file.sha256.lowercased() else { throw AssetError.checksum(file.path) }
        let destination = staging.appendingPathComponent(file.path)
        try fileManager.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: destination)
    }

    private func copy(_ source: URL, to destination: URL) throws {
        try fileManager.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fileManager.copyItem(at: source, to: destination)
    }

    /// Deletes every build except the ones still in use.
    func removeBuilds(except keep: Set<String>) {
        guard let entries = try? fileManager.contentsOfDirectory(atPath: buildsDir.path) else { return }
        for entry in entries where !keep.contains(entry) && !entry.hasSuffix(".partial") {
            try? fileManager.removeItem(at: buildsDir.appendingPathComponent(entry))
        }
    }

    static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static let session: URLSession = {
        let config = URLSessionConfiguration.default
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        return URLSession(configuration: config)
    }()

    static func download(_ url: URL) async throws -> (Data, Int) {
        var request = URLRequest(url: url)
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        let (data, response) = try await session.data(for: request)
        return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }
}
