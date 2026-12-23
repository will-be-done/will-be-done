import AuthenticationServices
import Foundation
import Network
import UIKit

/// Google sign-in for the shell: Google refuses OAuth inside web views, so the launch URL opens
/// in the system's sign-in sheet and returns to a listener on 127.0.0.1, the same loopback
/// flow as the desktop app (RFC 8252). The server needs no change.
@MainActor
final class GoogleAuth: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = GoogleAuth()

    private var active: (flowId: String, stop: () -> Void)?

    /// Only the selected server may open its fixed Google launch endpoint, as in the desktop
    /// app's `validateGoogleAuthLaunch`.
    nonisolated static func validateLaunch(_ input: String, server: Server) -> (url: URL, flowId: String)? {
        guard let url = URL(string: input), let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              Server.authority(of: url) == server.key, url.scheme?.lowercased() == server.origin.scheme,
              url.user == nil, url.password == nil, parts.fragment == nil,
              parts.path == "/api/auth/google/launch"
        else { return nil }
        let items = parts.queryItems ?? []
        let id = items.first { $0.name == "id" }?.value ?? ""
        let launch = items.first { $0.name == "launch" }?.value ?? ""
        guard items.count == 2, isToken(id), isToken(launch) else { return nil }
        let secure = server.origin.scheme == "https" || ["localhost", "127.0.0.1", "[::1]"].contains(server.origin.host ?? "")
        guard secure else { return nil }
        return (url, id)
    }

    nonisolated static func isToken(_ value: String) -> Bool {
        value.count == 43 && value.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
    }

    /// Resolves with the one-time code, or nil when the person closes the sheet.
    func run(launchURL: String, server: Server) async throws -> String? {
        guard let (url, flowId) = GoogleAuth.validateLaunch(launchURL, server: server) else {
            throw AuthError.invalidLaunch
        }
        active?.stop()

        let listener = try LoopbackListener(flowId: flowId)
        let port = try await listener.start()
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        parts.queryItems = (parts.queryItems ?? []) + [URLQueryItem(name: "port", value: String(port))]

        return await withCheckedContinuation { continuation in
            var resumed = false
            var session: ASWebAuthenticationSession?
            let finish: (String?) -> Void = { code in
                guard !resumed else { return }
                resumed = true
                listener.stop()
                session?.cancel()
                if self.active?.flowId == flowId { self.active = nil }
                continuation.resume(returning: code)
            }
            listener.onCode = { code in DispatchQueue.main.async { finish(code) } }
            // The callback scheme is never reached: the listener ends the session.
            session = ASWebAuthenticationSession(url: parts.url!, callbackURLScheme: "willbedone") { _, _ in
                DispatchQueue.main.async { finish(nil) }
            }
            session?.presentationContextProvider = self
            session?.prefersEphemeralWebBrowserSession = false
            active = (flowId, { finish(nil) })
            if session?.start() != true { finish(nil) }
        }
    }

    func cancel(flowId: String?) {
        guard let active, flowId == nil || active.flowId == flowId else { return }
        active.stop()
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap(\.windows).first { $0.isKeyWindow } ?? ASPresentationAnchor()
        }
    }

    enum AuthError: LocalizedError {
        case invalidLaunch
        var errorDescription: String? { "Invalid Google authentication URL" }
    }
}

/// Serves `GET /google-auth?state=<flow>&code=<code>` once on 127.0.0.1.
final class LoopbackListener {
    static let returnPage = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>Will Be Done</title></head><body><h1>Will Be Done</h1><p>Return to Will Be Done to continue.</p></body></html>"

    private let listener: NWListener
    private let flowId: String
    private let queue = DispatchQueue(label: "google-auth-loopback")
    var onCode: ((String?) -> Void)?

    init(flowId: String) throws {
        self.flowId = flowId
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = NWEndpoint.hostPort(host: .ipv4(.loopback), port: .any)
        listener = try NWListener(using: parameters)
    }

    func start() async throws -> UInt16 {
        try await withCheckedThrowingContinuation { continuation in
            var resumed = false
            listener.stateUpdateHandler = { [weak self] state in
                guard !resumed else { return }
                switch state {
                case .ready:
                    resumed = true
                    continuation.resume(returning: self?.listener.port?.rawValue ?? 0)
                case let .failed(error):
                    resumed = true
                    continuation.resume(throwing: error)
                default: break
                }
            }
            listener.newConnectionHandler = { [weak self] connection in self?.handle(connection) }
            listener.start(queue: queue)
        }
    }

    func stop() { listener.cancel() }

    private func handle(_ connection: NWConnection) {
        connection.start(queue: queue)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, _, _ in
            guard let self else { return }
            let line = data.flatMap { String(data: $0, encoding: .utf8) }?.split(separator: "\r\n").first.map(String.init) ?? ""
            let code = LoopbackListener.code(fromRequestLine: line, flowId: self.flowId)
            let matched = code != nil || LoopbackListener.isReturn(line, flowId: self.flowId)
            let body = matched ? LoopbackListener.returnPage : ""
            let status = matched ? "200 OK" : "404 Not Found"
            let response = "HTTP/1.1 \(status)\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
            connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
            if matched { self.onCode?(code) }
        }
    }

    static func isReturn(_ requestLine: String, flowId: String) -> Bool {
        guard let parts = components(requestLine) else { return false }
        return parts.path == "/google-auth" && parts.queryItems?.first { $0.name == "state" }?.value == flowId
    }

    static func code(fromRequestLine requestLine: String, flowId: String) -> String? {
        guard isReturn(requestLine, flowId: flowId), let parts = components(requestLine),
              let code = parts.queryItems?.first(where: { $0.name == "code" })?.value,
              GoogleAuth.isToken(code)
        else { return nil }
        return code
    }

    private static func components(_ requestLine: String) -> URLComponents? {
        let pieces = requestLine.split(separator: " ")
        guard pieces.count >= 2, pieces[0] == "GET" else { return nil }
        return URLComponents(string: "http://127.0.0.1\(pieces[1])")
    }
}
