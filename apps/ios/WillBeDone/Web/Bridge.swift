import Foundation
import UIKit
import WebKit
import WidgetKit

/// `window.mobileShell`, the interface in `apps/slices/src/mobile.ts`. Only the main frame of
/// the server's local origin can reach it.
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    static let version = 1
    static let handlerName = "wbdShell"

    let server: Server
    weak var host: BridgeHost?
    private let sqlite: NativeSQLite

    init(server: Server, host: BridgeHost, sqlite: NativeSQLite) {
        self.server = server
        self.host = host
        self.sqlite = sqlite
    }

    var userScript: WKUserScript {
        let origin = String(data: try! JSONEncoder().encode(server.origin.absoluteString), encoding: .utf8)!
        let source = """
        (() => {
          // WebKit hands a custom-scheme handler no body for Blob, FormData or
          // stream requests, so those reach the proxy as bytes.
          const nativeFetch = window.fetch.bind(window);
          const opaque = (body) =>
            body instanceof Blob || body instanceof FormData || body instanceof ReadableStream;
          window.fetch = async (input, init) => {
            const body = init?.body ?? (input instanceof Request ? input.body : null);
            if (!body || (!opaque(body) && !(input instanceof Request && !init?.body))) {
              return nativeFetch(input, init);
            }
            const request = new Request(input, init);
            const bytes = await request.arrayBuffer();
            return nativeFetch(request.url, {
              method: request.method,
              headers: request.headers,
              body: bytes,
              credentials: request.credentials,
              cache: request.cache,
              redirect: request.redirect,
              referrer: request.referrer,
              integrity: request.integrity,
              keepalive: request.keepalive,
              signal: init?.signal ?? request.signal,
            });
          };
          const handler = window.webkit.messageHandlers.\(Bridge.handlerName);
          const call = (method, args) => handler.postMessage({ method, args: args ?? {} });
          window.mobileShell = Object.freeze({
            version: \(Bridge.version),
            platform: "ios",
            serverOrigin: \(origin),
            runGoogleAuth: (url) => call("runGoogleAuth", { url }),
            cancelGoogleAuth: (flowId) => call("cancelGoogleAuth", { flowId }),
            oidcSignIn: true,
            updateWebApp: () => call("updateWebApp"),
            changeServer: () => call("changeServer"),
            publishWidget: (snapshot) => call("publishWidget", { snapshot }),
            takeSharedItems: () => call("takeSharedItems"),
            ackSharedItems: (ids) => call("ackSharedItems", { ids }),
            haptic: () => call("haptic"),
            sqlite: Object.freeze({
              open: (name) => call("sqliteOpen", { name }),
              run: (handle, request) => call("sqliteRun", { handle, request }),
            }),
          });
        })();
        """
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        let authority = origin.port > 0 ? "\(origin.host):\(origin.port)" : origin.host
        guard message.frameInfo.isMainFrame, origin.protocol == Server.scheme, authority == server.key,
              let body = message.body as? [String: Any], let method = body["method"] as? String
        else {
            replyHandler(nil, "Not allowed")
            return
        }
        let args = body["args"] as? [String: Any] ?? [:]
        // Storage calls go straight to their connection's queue, not through the main actor.
        if method == "sqliteRun" {
            guard let handle = args["handle"] as? Int, let request = args["request"] as? String else {
                replyHandler(nil, BridgeError.badArguments.localizedDescription)
                return
            }
            sqlite.run(handle: handle, request: request) { result in
                DispatchQueue.main.async {
                    switch result {
                    case let .success(rows): replyHandler(rows, nil)
                    case let .failure(error): replyHandler(nil, error.localizedDescription)
                    }
                }
            }
            return
        }
        Task { @MainActor in
            do {
                replyHandler(try await self.handle(method, args), nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }
    }

    @MainActor
    private func handle(_ method: String, _ args: [String: Any]) async throws -> Any? {
        switch method {
        case "runGoogleAuth":
            guard let url = args["url"] as? String else { throw BridgeError.badArguments }
            return try await GoogleAuth.shared.run(launchURL: url, server: server)
        case "cancelGoogleAuth":
            GoogleAuth.shared.cancel(flowId: args["flowId"] as? String)
            return nil
        case "updateWebApp":
            return try await host?.updateWebApp() ?? false
        case "changeServer":
            host?.changeServer()
            return nil
        case "publishWidget":
            guard let snapshot = args["snapshot"] else { throw BridgeError.badArguments }
            if snapshot is NSNull {
                WidgetSnapshot.clear()
                return nil
            }
            let data = try JSONSerialization.data(withJSONObject: snapshot)
            _ = try JSONDecoder().decode(WidgetSnapshot.self, from: data)
            try data.write(to: AppGroup.widgetFile, options: .atomic)
            WidgetCenter.shared.reloadAllTimelines()
            return nil
        case "haptic":
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            return nil
        case "takeSharedItems":
            let items = ShareQueue.all()
            return try JSONSerialization.jsonObject(with: JSONEncoder().encode(items))
        case "sqliteOpen":
            guard let name = args["name"] as? String else { throw BridgeError.badArguments }
            return try sqlite.open(name: name)
        case "ackSharedItems":
            ShareQueue.remove(ids: args["ids"] as? [String] ?? [])
            return nil
        default:
            throw BridgeError.unknownMethod(method)
        }
    }
}

@MainActor
protocol BridgeHost: AnyObject {
    func updateWebApp() async throws -> Bool
    func changeServer()
}

enum BridgeError: LocalizedError {
    case badArguments
    case unknownMethod(String)

    var errorDescription: String? {
        switch self {
        case .badArguments: "Invalid arguments"
        case let .unknownMethod(name): "Unknown method \(name)"
        }
    }
}

extension WidgetSnapshot {
    /// Leaving an account or a server must not leave its tasks on the Home Screen.
    static func clear() {
        try? FileManager.default.removeItem(at: AppGroup.widgetFile)
        WidgetCenter.shared.reloadAllTimelines()
    }
}
