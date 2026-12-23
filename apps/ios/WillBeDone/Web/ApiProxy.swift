import Foundation

/// Forwards the web app's relative `/api` requests to the server and streams the answer back,
/// so the web app needs no API base URL inside the shell.
final class ApiProxy: NSObject, URLSessionDataDelegate {
    let server: Server
    private var session: URLSession!
    private var responders: [Int: Responder] = [:]
    private let lock = NSLock()

    init(server: Server) {
        self.server = server
        super.init()
        let config = URLSessionConfiguration.default
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 120
        session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }

    /// Request headers WebKit or URLSession owns, or that would name the local origin.
    static let droppedRequestHeaders: Set<String> = ["host", "origin", "referer", "content-length", "connection", "cookie"]
    /// Response headers that no longer hold once URLSession decoded the body.
    static let droppedResponseHeaders: Set<String> = ["content-encoding", "content-length", "transfer-encoding", "connection"]

    func makeRequest(_ request: URLRequest) -> URLRequest? {
        guard let local = request.url, let remote = server.remoteURL(for: local) else { return nil }
        var forwarded = URLRequest(url: remote)
        forwarded.httpMethod = request.httpMethod ?? "GET"
        forwarded.timeoutInterval = 120
        for (name, value) in request.allHTTPHeaderFields ?? [:]
        where !ApiProxy.droppedRequestHeaders.contains(name.lowercased()) {
            forwarded.setValue(value, forHTTPHeaderField: name)
        }
        // The server checks Origin for CSRF and picks Google's return domain from it.
        forwarded.setValue(server.origin.absoluteString, forHTTPHeaderField: "Origin")
        if let referer = request.value(forHTTPHeaderField: "Referer").flatMap(URL.init(string:)),
           server.isAppURL(referer), let remoteReferer = server.remoteURL(for: referer) {
            forwarded.setValue(remoteReferer.absoluteString, forHTTPHeaderField: "Referer")
        }
        if let body = request.httpBody {
            forwarded.httpBody = body
        } else if let stream = request.httpBodyStream {
            forwarded.httpBody = ApiProxy.read(stream)
        }
        return forwarded
    }

    func forward(_ request: URLRequest, to responder: Responder) {
        guard let forwarded = makeRequest(request) else {
            responder.fail(URLError(.badURL))
            return
        }
        let task = session.dataTask(with: forwarded)
        lock.withLock { responders[task.taskIdentifier] = responder }
        responder.cancel = { task.cancel() }
        task.resume()
    }

    private func responder(for task: URLSessionTask) -> Responder? {
        lock.withLock { responders[task.taskIdentifier] }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let http = response as? HTTPURLResponse
        var headers: [String: String] = [:]
        for (key, value) in http?.allHeaderFields ?? [:] {
            guard let name = key as? String, !ApiProxy.droppedResponseHeaders.contains(name.lowercased()) else { continue }
            headers[name] = "\(value)"
        }
        let status = http?.statusCode ?? 502
        if let responder = responder(for: dataTask) {
            DispatchQueue.main.async { responder.head(status: status, headers: headers) }
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let responder = responder(for: dataTask) else { return }
        DispatchQueue.main.async { responder.body(data) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let responder = lock.withLock { responders.removeValue(forKey: task.taskIdentifier) }
        guard let responder else { return }
        DispatchQueue.main.async {
            if let error { responder.fail(error) } else { responder.finish() }
        }
    }

    static func read(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data()
        let size = 64 * 1024
        let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: size)
        defer { buffer.deallocate() }
        while stream.hasBytesAvailable {
            let read = stream.read(buffer, maxLength: size)
            if read <= 0 { break }
            data.append(buffer, count: read)
        }
        return data
    }
}
