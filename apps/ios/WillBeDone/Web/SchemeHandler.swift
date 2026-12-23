import Foundation
import UniformTypeIdentifiers
import WebKit

/// Serves the web app at `wbd://<server>/`: files from the downloaded build, `/api` from the
/// server through `ApiProxy`, and anything else (emoji, backgrounds) from the server once,
/// then from a cache on disk.
final class SchemeHandler: NSObject, WKURLSchemeHandler {
    let server: Server
    let store: AssetStore
    /// The build new requests resolve in: the running page's, or a loading document's.
    var buildDir: URL
    /// The running page's build while a new document loads from another one. Its lazy chunks
    /// keep resolving there; built file names carry a content hash, so one name never means
    /// two different files.
    var runningBuildDir: URL?
    private let proxy: ApiProxy
    private var active: [ObjectIdentifier: Responder] = [:]

    init(server: Server, store: AssetStore, buildDir: URL) {
        self.server = server
        self.store = store
        self.buildDir = buildDir
        self.proxy = ApiProxy(server: server)
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, server.isAppURL(url) else {
            task.didFailWithError(URLError(.unsupportedURL))
            return
        }
        let path = url.path.isEmpty ? "/" : url.path
        if path == "/api" || path.hasPrefix("/api/") {
            let responder = track(task)
            proxy.forward(task.request, to: responder)
            return
        }
        serveStatic(path: path, task: task)
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        active.removeValue(forKey: ObjectIdentifier(task))?.stop()
    }

    private func track(_ task: WKURLSchemeTask) -> Responder {
        let id = ObjectIdentifier(task)
        let responder = Responder(task: task) { [weak self] in self?.active[id] = nil }
        active[id] = responder
        return responder
    }

    private func serveStatic(path: String, task: WKURLSchemeTask) {
        let relative = String(path.dropFirst())
        if let file = buildFile(relative) {
            respond(task, file: file)
            return
        }
        let hasExtension = (relative.split(separator: "/").last ?? "").contains(".")
        guard hasExtension, ShellManifest.isSafePath(relative) else {
            // A route of the single-page app.
            respond(task, file: buildDir.appendingPathComponent("index.html"))
            return
        }
        let cached = store.runtimeCacheDir.appendingPathComponent(relative)
        if FileManager.default.fileExists(atPath: cached.path) {
            respond(task, file: cached)
            return
        }
        guard let remote = task.request.url.flatMap(server.remoteURL) else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        let responder = track(task)
        let request = URLRequest(url: remote)
        let dataTask = URLSession.shared.dataTask(with: request) { data, response, error in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if let data, status == 200 {
                try? FileManager.default.createDirectory(at: cached.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? data.write(to: cached, options: .atomic)
            }
            DispatchQueue.main.async {
                if let error { responder.fail(error); return }
                responder.respond(status: status, headers: ["Content-Type": SchemeHandler.mimeType(for: relative)], body: data ?? Data())
            }
        }
        responder.cancel = { dataTask.cancel() }
        dataTask.resume()
    }

    func buildFile(_ relative: String) -> URL? {
        resolve(relative, in: buildDir) ?? runningBuildDir.flatMap { resolve(relative, in: $0) }
    }

    private func resolve(_ relative: String, in dir: URL) -> URL? {
        let target = relative.isEmpty ? "index.html" : relative
        guard ShellManifest.isSafePath(target) else { return nil }
        let file = dir.appendingPathComponent(target)
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: file.path, isDirectory: &isDir), !isDir.boolValue else { return nil }
        return file
    }

    private func respond(_ task: WKURLSchemeTask, file: URL) {
        guard let data = try? Data(contentsOf: file, options: .mappedIfSafe) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let headers = [
            "Content-Type": SchemeHandler.mimeType(for: file.lastPathComponent),
            "Content-Length": String(data.count),
            "Cache-Control": "no-cache",
        ]
        let response = HTTPURLResponse(url: task.request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    static func mimeType(for name: String) -> String {
        let ext = (name as NSString).pathExtension.lowercased()
        switch ext {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json", "webmanifest": return "application/json"
        case "wasm": return "application/wasm"
        case "svg": return "image/svg+xml"
        case "txt": return "text/plain; charset=utf-8"
        default:
            return UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
        }
    }
}

/// Answers one scheme task on the main thread, at most once, and never after WebKit stopped
/// it: answering a stopped task raises an Objective-C exception.
final class Responder {
    private weak var task: WKURLSchemeTask?
    private var finished = false
    /// Cancels the network work behind this answer.
    var cancel: (() -> Void)?
    private var onDone: (() -> Void)?

    init(task: WKURLSchemeTask, onDone: @escaping () -> Void = {}) {
        self.task = task
        self.onDone = onDone
    }

    private func done() {
        finished = true
        cancel = nil
        onDone?()
        onDone = nil
    }

    func stop() {
        let cancel = cancel
        done()
        cancel?()
    }

    func head(status: Int, headers: [String: String]) {
        guard !finished, let task, let url = task.request.url,
              let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)
        else { return }
        task.didReceive(response)
    }

    func body(_ data: Data) {
        guard !finished, let task, !data.isEmpty else { return }
        task.didReceive(data)
    }

    func finish() {
        guard !finished, let task else { return }
        done()
        task.didFinish()
    }

    func fail(_ error: Error) {
        guard !finished, let task else { return }
        done()
        task.didFailWithError(error)
    }

    func respond(status: Int, headers: [String: String], body data: Data) {
        head(status: status, headers: headers)
        body(data)
        finish()
    }
}

/// Which build serves the page. A new document loads the newest build; the running page keeps
/// its own until that document commits, and gets it back if the load fails. Loads can overlap,
/// so only the latest one's outcome counts.
struct BuildSwitch {
    private(set) var committed: URL
    private var loading: (id: ObjectIdentifier?, dir: URL)?

    init(committed: URL) { self.committed = committed }

    mutating func start(_ id: ObjectIdentifier?, latest: URL?) -> URL {
        let dir = latest ?? committed
        loading = (id, dir)
        return dir
    }

    mutating func commit(_ id: ObjectIdentifier?) {
        guard let loading, loading.id == id else { return }
        committed = loading.dir
        self.loading = nil
    }

    /// The build to serve after a load failed: the running page's, unless a newer load is
    /// still on its way.
    mutating func fail(_ id: ObjectIdentifier?) -> URL {
        guard let loading, loading.id == id else { return self.loading?.dir ?? committed }
        self.loading = nil
        return committed
    }
}
