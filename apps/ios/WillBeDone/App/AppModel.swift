import Foundation
import SwiftUI

/// Which screen the app shows, and the one place that downloads web app builds.
@MainActor
final class AppModel: ObservableObject {
    enum Phase: Equatable {
        case setup(error: String?)
        case installing(Server)
        case failed(Server, String)
        case ready(Server, buildDir: URL)
    }

    @Published private(set) var phase: Phase
    /// A path to open once the web app shows (a widget tap, a share).
    @Published var pendingPath: String?

    private var updating: Task<String?, Error>?
    private var lastUpdateCheck = Date.distantPast
    private static let serverKey = "server"

    init() {
        if let server = AppModel.savedServer {
            let store = AssetStore(server: server)
            if let dir = store.currentBuildDir {
                phase = .ready(server, buildDir: dir)
            } else {
                phase = .installing(server)
            }
        } else {
            phase = .setup(error: nil)
        }
        if case let .installing(server) = phase { Task { await install(server) } }
    }

    static var savedServer: Server? {
        guard let data = UserDefaults.standard.data(forKey: serverKey) else { return nil }
        return try? JSONDecoder().decode(Server.self, from: data)
    }

    var server: Server? {
        switch phase {
        case .setup: nil
        case let .installing(server), let .failed(server, _), let .ready(server, _): server
        }
    }

    func connect(to server: Server) async {
        phase = .installing(server)
        if let problem = await ServerCheck.run(server) {
            phase = .setup(error: problem)
            return
        }
        UserDefaults.standard.set(try? JSONEncoder().encode(server), forKey: AppModel.serverKey)
        await install(server)
    }

    func retry() {
        guard let server else { return }
        Task { await install(server) }
    }

    func changeServer() {
        updating?.cancel()
        updating = nil
        WidgetSnapshot.clear()
        phase = .setup(error: nil)
    }

    private func install(_ server: Server) async {
        phase = .installing(server)
        do {
            _ = try await update(server)
            let store = AssetStore(server: server)
            guard let dir = store.currentBuildDir else { throw AssetError.invalidManifest("no build") }
            phase = .ready(server, buildDir: dir)
        } catch {
            phase = .failed(server, AppModel.describe(error))
        }
    }

    /// Downloads the server's newest build, once at a time. Returns the new build's id.
    func update(_ server: Server) async throws -> String? {
        if let updating { return try await updating.value }
        let task = Task { try await AssetStore(server: server).update() }
        updating = task
        defer { updating = nil }
        lastUpdateCheck = Date()
        return try await task.value
    }

    /// A quiet check when the app comes to the foreground; the new build runs on the next load.
    func checkForUpdate() {
        guard case let .ready(server, _) = phase, Date().timeIntervalSince(lastUpdateCheck) > 10 * 60 else { return }
        Task { _ = try? await update(server) }
    }

    func open(_ url: URL) {
        guard url.scheme == "willbedone", url.host == "open",
              let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "path" })?.value,
              path.hasPrefix("/"), !path.hasPrefix("//")
        else { return }
        pendingPath = path
    }

    nonisolated static func describe(_ error: Error) -> String {
        if let error = error as? URLError {
            switch error.code {
            case .notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotConnectToHost, .cannotFindHost:
                return "Can't reach the server. Connect to the internet to finish setting up the app."
            case .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateNotYetValid, .serverCertificateHasUnknownRoot:
                return "The server's certificate isn't trusted by this device."
            default: break
            }
        }
        // Servers older than the app answer unknown paths with index.html, not 404.
        if case let AssetError.badStatus(path, 404) = error, path == ShellManifest.path { return unsupported }
        if error is DecodingError { return unsupported }
        return error.localizedDescription
    }

    nonisolated static let unsupported = "This server doesn't support the iOS app yet. Update the server and try again."
}

/// Confirms an address is a Will Be Done server, like the desktop app's server check.
enum ServerCheck {
    static let file = "631521eb-a436-4740-9db3-e6f1d72392fe.json"
    static let nonce = "4f2c9a71-f7bb-4a57-b9b9-6d433c9f5b2e"

    /// Nil when the server checks out; otherwise what to tell the person.
    static func run(_ server: Server) async -> String? {
        do {
            let (data, status) = try await AssetStore.download(server.origin.appendingPathComponent(file))
            guard status == 200 else {
                return status == 404
                    ? "\(server.origin.absoluteString) isn't a Will Be Done server."
                    : "The server answered with status \(status)."
            }
            let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            guard payload?["nonce"] as? String == nonce else {
                return "\(server.origin.absoluteString) isn't a Will Be Done server."
            }
            return nil
        } catch {
            return AppModel.describe(error)
        }
    }
}
