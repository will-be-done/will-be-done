import Foundation

/// The server the app talks to, and the local origin the web app runs at for it.
struct Server: Codable, Equatable {
    static let scheme = "wbd"
    static let hosted = Server(origin: URL(string: "https://app.will-be-done.app")!)

    /// `https://host[:port]`, without a path.
    let origin: URL

    init(origin: URL) {
        var parts = URLComponents()
        parts.scheme = origin.scheme?.lowercased()
        parts.host = origin.host?.lowercased()
        parts.port = origin.port
        self.origin = parts.url ?? origin
    }

    /// `host[:port]` of the server.
    var authority: String {
        let host = origin.host ?? ""
        return origin.port.map { "\(host):\($0)" } ?? host
    }

    /// The authority of the local origin and the name of the server's folders. Plain http
    /// gets its own, so it never shares a session or storage with https on the same host;
    /// `_` cannot appear in a DNS host name, so it never collides with a real one.
    var key: String {
        origin.scheme == "http" ? "http_.\(authority)" : authority
    }

    /// One local origin per server keeps each server's IndexedDB and localStorage apart.
    var appOrigin: URL { URL(string: "\(Server.scheme)://\(key)")! }

    /// Maps a local `wbd://` URL to the same path and query on the server.
    func remoteURL(for local: URL) -> URL? {
        guard var parts = URLComponents(url: local, resolvingAgainstBaseURL: false) else { return nil }
        parts.scheme = origin.scheme
        parts.host = origin.host
        parts.port = origin.port
        return parts.url
    }

    func isAppURL(_ url: URL) -> Bool {
        url.scheme?.lowercased() == Server.scheme && Server.authority(of: url) == key
    }

    static func authority(of url: URL) -> String {
        let host = url.host?.lowercased() ?? ""
        return url.port.map { "\(host):\($0)" } ?? host
    }

    /// Parses what a person typed: a bare host means https.
    static func parse(_ input: String) -> Server? {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        if !text.contains("://") { text = "https://\(text)" }
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http", let host = url.host, !host.isEmpty,
              // `_` is reserved for the http key prefix; DNS host names never contain it.
              !host.contains("_"),
              url.user == nil, url.password == nil else { return nil }
        return Server(origin: url)
    }
}
