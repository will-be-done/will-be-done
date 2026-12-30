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

    /// Only the selected server may open its Google or OIDC launch endpoints, as in the desktop
    /// app's `validateGoogleAuthLaunch`.
    nonisolated static func validateLaunch(_ input: String, server: Server) -> (url: URL, flowId: String)? {
        guard let url = URL(string: input), let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              Server.authority(of: url) == server.authority, url.scheme?.lowercased() == server.origin.scheme,
              url.user == nil, url.password == nil, parts.fragment == nil,
              isLaunchPath(parts.path)
        else { return nil }
        let items = parts.queryItems ?? []
        let id = items.first { $0.name == "id" }?.value ?? ""
        let launch = items.first { $0.name == "launch" }?.value ?? ""
        guard items.count == 2, isToken(id), isToken(launch) else { return nil }
        let secure = server.origin.scheme == "https" || ["localhost", "127.0.0.1", "[::1]"].contains(server.origin.host ?? "")
        guard secure else { return nil }
        return (url, id)
    }

    /// `/api/auth/google/launch` or `/api/auth/oidc/<provider>/launch`.
    nonisolated static func isLaunchPath(_ path: String) -> Bool {
        if path == "/api/auth/google/launch" { return true }
        let prefix = "/api/auth/oidc/", suffix = "/launch"
        guard path.hasPrefix(prefix), path.hasSuffix(suffix) else { return false }
        let provider = path.dropFirst(prefix.count).dropLast(suffix.count)
        return (1...32).contains(provider.count)
            && provider.allSatisfy { $0.isASCII && ($0.isLowercase || $0.isNumber || $0 == "_") }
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
        // Owns the flow while the listener starts, so a cancel then still stops it.
        let cancelled = Flag()
        active = (flowId, {
            cancelled.value = true
            listener.stop()
        })
        let port: UInt16
        do {
            port = try await listener.start()
        } catch {
            if active?.flowId == flowId { active = nil }
            if cancelled.value { return nil }
            throw error
        }
        guard !cancelled.value else {
            if active?.flowId == flowId { active = nil }
            return nil
        }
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

    private final class Flag {
        var value = false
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

    /// Start and stop both run on the main actor, so a stop either comes before start's check
    /// or after the state handler that resumes on `.cancelled` is installed.
    @MainActor
    func start() async throws -> UInt16 {
        if stopped { throw CancellationError() }
        return try await withCheckedThrowingContinuation { continuation in
            var resumed = false
            listener.stateUpdateHandler = { [weak self] state in
                guard !resumed, let outcome = LoopbackListener.startOutcome(state, port: self?.listener.port?.rawValue)
                else { return }
                resumed = true
                continuation.resume(with: outcome)
            }
            listener.newConnectionHandler = { [weak self] connection in self?.handle(connection) }
            listener.start(queue: queue)
        }
    }

    /// How a listener state ends `start()`: nil while it is still starting.
    static func startOutcome(_ state: NWListener.State, port: UInt16?) -> Result<UInt16, Error>? {
        switch state {
        case .ready: .success(port ?? 0)
        case let .failed(error): .failure(error)
        case .cancelled: .failure(CancellationError())
        default: nil
        }
    }

    @MainActor private var stopped = false

    @MainActor
    func stop() {
        stopped = true
        listener.cancel()
    }

    private func handle(_ connection: NWConnection) {
        connection.start(queue: queue)
        receiveRequestLine(connection, buffer: Data())
    }

    /// TCP can deliver the request in pieces; parse only once the request line is complete.
    private func receiveRequestLine(_ connection: NWConnection, buffer: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16 * 1024) { [weak self] data, _, isComplete, error in
            guard let self else { return }
            var buffer = buffer
            if let data { buffer.append(data) }
            guard let line = LoopbackListener.requestLine(in: buffer, ended: error != nil || isComplete) else {
                self.receiveRequestLine(connection, buffer: buffer)
                return
            }
            self.respond(connection, requestLine: line)
        }
    }

    private func respond(_ connection: NWConnection, requestLine line: String) {
        let code = LoopbackListener.code(fromRequestLine: line, flowId: flowId)
        let matched = code != nil || LoopbackListener.isReturn(line, flowId: flowId)
        let body = matched ? LoopbackListener.returnPage : ""
        let status = matched ? "200 OK" : "404 Not Found"
        let response = "HTTP/1.1 \(status)\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
        connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
        if matched { onCode?(code) }
    }

    static let maxRequestLine = 16 * 1024

    /// The request line once it is complete, nil while more bytes may come, and "" for a
    /// request to refuse (cut off, too long, not UTF-8).
    static func requestLine(in buffer: Data, ended: Bool) -> String? {
        if let end = buffer.range(of: Data("\r\n".utf8)) {
            guard end.lowerBound - buffer.startIndex <= maxRequestLine else { return "" }
            return String(data: buffer[..<end.lowerBound], encoding: .utf8) ?? ""
        }
        return ended || buffer.count >= maxRequestLine ? "" : nil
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
