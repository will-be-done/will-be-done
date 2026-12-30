import XCTest
@testable import WillBeDone

final class ServerTests: XCTestCase {
    func testParsesWhatPeopleType() {
        XCTAssertEqual(Server.parse("Example.com")?.origin.absoluteString, "https://example.com")
        XCTAssertEqual(Server.parse(" http://LOCALHOST:3517/some/path ")?.origin.absoluteString, "http://localhost:3517")
        XCTAssertNil(Server.parse(""))
        XCTAssertNil(Server.parse("ftp://example.com"))
        XCTAssertNil(Server.parse("https://user:pass@example.com"))
    }

    func testLocalOriginIsPerServer() {
        let server = Server.parse("https://example.com:8443")!
        XCTAssertEqual(server.appOrigin.absoluteString, "wbd://example.com:8443")
        XCTAssertTrue(server.isAppURL(URL(string: "wbd://example.com:8443/spaces")!))
        XCTAssertFalse(server.isAppURL(URL(string: "wbd://example.com/spaces")!))
        XCTAssertFalse(server.isAppURL(URL(string: "https://example.com:8443/spaces")!))
        XCTAssertEqual(
            server.remoteURL(for: URL(string: "wbd://example.com:8443/api/x?a=1")!)?.absoluteString,
            "https://example.com:8443/api/x?a=1"
        )
    }

    func testPlainHttpNeverSharesTheHttpsOrigin() {
        let secure = Server.parse("https://localhost:3517")!
        let plain = Server.parse("http://localhost:3517")!
        XCTAssertNotEqual(secure.key, plain.key)
        XCTAssertNil(Server.parse("https://http_.localhost:3517"))
        XCTAssertEqual(plain.appOrigin.absoluteString, "wbd://http_.localhost:3517")
        XCTAssertTrue(plain.isAppURL(URL(string: "wbd://http_.localhost:3517/spaces")!))
        XCTAssertFalse(secure.isAppURL(URL(string: "wbd://http_.localhost:3517/spaces")!))
        XCTAssertEqual(
            plain.remoteURL(for: URL(string: "wbd://http_.localhost:3517/api/x")!)?.absoluteString,
            "http://localhost:3517/api/x"
        )
    }
}

final class ManifestTests: XCTestCase {
    private let sha = String(repeating: "a", count: 64)

    func testRejectsPathsOutsideTheBuild() {
        for path in ["../x.js", "/etc/passwd", "a/../../b", "a//b", "a\\b", "./a", ""] {
            XCTAssertFalse(ShellManifest.isSafePath(path), path)
        }
        XCTAssertTrue(ShellManifest.isSafePath("assets/index-abc.js"))
        XCTAssertFalse(ShellManifest.isSafeName(".."))
        XCTAssertFalse(ShellManifest.isSafeName("a/b"))
    }

    func testRequiresIndexAndHexHashes() {
        XCTAssertThrowsError(try ShellManifest(buildId: "b1", files: [.init(path: "a.js", sha256: sha, size: 1)]).validate())
        XCTAssertThrowsError(try ShellManifest(buildId: "b1", files: [.init(path: "index.html", sha256: "zz", size: 1)]).validate())
        XCTAssertNoThrow(try ShellManifest(buildId: "b1", files: [.init(path: "index.html", sha256: sha, size: 1)]).validate())
    }
}

final class AssetStoreTests: XCTestCase {
    private var root: URL!
    private let server = Server.parse("https://example.com")!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    private func manifest(_ id: String, _ files: [String: String]) -> Data {
        let entries = files.keys.sorted().map {
            ShellManifest.File(path: $0, sha256: AssetStore.sha256(Data(files[$0]!.utf8)), size: files[$0]!.utf8.count)
        }
        return try! JSONEncoder().encode(ShellManifest(buildId: id, files: entries))
    }

    /// Serves `files` and the manifest for `id`, except paths in `overrides`.
    private func store(_ id: String, _ files: [String: String], overrides: [String: (Data, Int)] = [:],
                       fetched: (@Sendable (String) -> Void)? = nil) -> AssetStore {
        let manifest = manifest(id, files)
        return AssetStore(server: server, root: root) { url in
            let path = String(url.path.dropFirst())
            fetched?(path)
            if let override = overrides[path] { return override }
            if path == ShellManifest.path { return (manifest, 200) }
            guard let body = files[path] else { return (Data(), 404) }
            return (Data(body.utf8), 200)
        }
    }

    func testInstallsAndSwitches() async throws {
        let first = store("b1", ["index.html": "<html>1", "assets/a.js": "a1"])
        let installed = try await first.update()
        XCTAssertEqual(installed, "b1")
        XCTAssertEqual(first.currentBuildId, "b1")
        XCTAssertEqual(try String(contentsOf: first.buildDir("b1").appendingPathComponent("assets/a.js")), "a1")
        let again = try await first.update()
        XCTAssertNil(again)
    }

    func testChecksumMismatchNeverSwitches() async throws {
        _ = try await store("b1", ["index.html": "<html>1"]).update()
        let bad = store("b2", ["index.html": "<html>2", "a.js": "a2"], overrides: ["a.js": (Data("evil".utf8), 200)])
        do {
            _ = try await bad.update()
            XCTFail("expected a checksum error")
        } catch {
            XCTAssertEqual(error as? AssetError, .checksum("a.js"))
        }
        XCTAssertEqual(bad.currentBuildId, "b1")
        XCTAssertFalse(FileManager.default.fileExists(atPath: bad.buildDir("b2").path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: bad.buildsDir.appendingPathComponent("b2.partial").path))
    }

    func testFailedDownloadNeverSwitches() async throws {
        _ = try await store("b1", ["index.html": "<html>1"]).update()
        let broken = store("b2", ["index.html": "<html>2", "a.js": "a2"], overrides: ["a.js": (Data(), 500)])
        do {
            _ = try await broken.update()
            XCTFail("expected a status error")
        } catch {}
        XCTAssertEqual(broken.currentBuildId, "b1")
    }

    func testReusesUnchangedFiles() async throws {
        _ = try await store("b1", ["index.html": "<html>1", "same.js": "s"]).update()
        let paths = Paths()
        _ = try await store("b2", ["index.html": "<html>2", "same.js": "s"], fetched: { paths.add($0) }).update()
        XCTAssertEqual(paths.all.sorted(), ["index.html", ShellManifest.path])
    }

    func testRejectsAPageInsteadOfAManifest() async throws {
        let old = AssetStore(server: server, root: root) { _ in (Data("<!doctype html>".utf8), 200) }
        do {
            _ = try await old.update()
            XCTFail("expected a decoding error")
        } catch {
            XCTAssertTrue(error is DecodingError)
        }
        XCTAssertNil(old.currentBuildId)
    }

    func testRemovesOldBuilds() async throws {
        let s1 = store("b1", ["index.html": "1"])
        _ = try await s1.update()
        _ = try await store("b2", ["index.html": "2"]).update()
        s1.removeBuilds(except: ["b2"])
        XCTAssertFalse(FileManager.default.fileExists(atPath: s1.buildDir("b1").path))
        XCTAssertEqual(s1.currentBuildId, "b2")
    }
}

private final class Paths: @unchecked Sendable {
    private let lock = NSLock()
    private var paths: [String] = []
    func add(_ path: String) { lock.withLock { paths.append(path) } }
    var all: [String] { lock.withLock { paths } }
}

final class GoogleAuthTests: XCTestCase {
    private let server = Server.parse("https://example.com")!
    private let token = String(repeating: "A", count: 43)

    func testReadsTheRequestLineAcrossPiecesWithinItsLimit() {
        let line = "GET /google-auth?state=\(token)&code=\(token) HTTP/1.1"
        var buffer = Data(line.prefix(30).utf8)
        XCTAssertNil(LoopbackListener.requestLine(in: buffer, ended: false))
        buffer.append(Data((line.dropFirst(30) + "\r\nHost: x\r\n").utf8))
        XCTAssertEqual(LoopbackListener.requestLine(in: buffer, ended: false), line)

        XCTAssertEqual(LoopbackListener.requestLine(in: Data(line.utf8), ended: true), "")
        let long = Data(String(repeating: "a", count: LoopbackListener.maxRequestLine + 1).utf8)
        XCTAssertEqual(LoopbackListener.requestLine(in: long, ended: false), "")
        XCTAssertEqual(LoopbackListener.requestLine(in: long + Data("\r\n".utf8), ended: false), "")
    }

    func testAStopBeforeReadyEndsTheStartWithAnError() throws {
        XCTAssertNil(LoopbackListener.startOutcome(.setup, port: nil))
        XCTAssertNil(LoopbackListener.startOutcome(.waiting(.posix(.ENETDOWN)), port: nil))
        XCTAssertThrowsError(try XCTUnwrap(LoopbackListener.startOutcome(.cancelled, port: nil)).get()) {
            XCTAssertTrue($0 is CancellationError)
        }
        XCTAssertThrowsError(try XCTUnwrap(LoopbackListener.startOutcome(.failed(.posix(.EADDRINUSE)), port: nil)).get())
        XCTAssertEqual(try LoopbackListener.startOutcome(.ready, port: 4321)?.get(), 4321)
    }

    @MainActor
    func testStoppingBeforeOrDuringStartupEndsTheStart() async throws {
        let early = try LoopbackListener(flowId: token)
        early.stop()
        do {
            _ = try await early.start()
            XCTFail("A stopped listener must not start")
        } catch {}

        let during = try LoopbackListener(flowId: token)
        let starting = Task { @MainActor in try await during.start() }
        await Task.yield()
        during.stop()
        do {
            _ = try await starting.value
            // Became ready before the stop arrived; the stop still closed it.
        } catch {}
    }

    func testAcceptsOnlyTheServersLaunchEndpoint() {
        for good in [
            "https://example.com/api/auth/google/launch?id=\(token)&launch=\(token)",
            "https://example.com/api/auth/oidc/pocket_id/launch?id=\(token)&launch=\(token)",
        ] {
            XCTAssertEqual(GoogleAuth.validateLaunch(good, server: server)?.flowId, token, good)
        }
        for bad in [
            "https://example.com/api/auth/oidc/launch?id=\(token)&launch=\(token)",
            "https://example.com/api/auth/oidc/Pocket/launch?id=\(token)&launch=\(token)",
            "https://example.com/api/auth/oidc/a/b/launch?id=\(token)&launch=\(token)",
            "https://evil.com/api/auth/google/launch?id=\(token)&launch=\(token)",
            "http://example.com/api/auth/google/launch?id=\(token)&launch=\(token)",
            "https://example.com/api/auth/google/other?id=\(token)&launch=\(token)",
            "https://example.com/api/auth/google/launch?id=\(token)&launch=\(token)&x=1",
            "https://example.com/api/auth/google/launch?id=short&launch=\(token)",
            "https://example.com/api/auth/google/launch?id=\(token)&launch=\(token)#f",
        ] {
            XCTAssertNil(GoogleAuth.validateLaunch(bad, server: server), bad)
        }
    }

    func testPlainHttpOnlyForLocalServers() {
        let local = Server.parse("http://localhost:3517")!
        let url = "http://localhost:3517/api/auth/google/launch?id=\(token)&launch=\(token)"
        XCTAssertNotNil(GoogleAuth.validateLaunch(url, server: local))
        let lan = Server.parse("http://192.168.1.5")!
        XCTAssertNil(GoogleAuth.validateLaunch("http://192.168.1.5/api/auth/google/launch?id=\(token)&launch=\(token)", server: lan))
    }

    func testLoopbackReadsTheCodeForItsFlowOnly() {
        let line = "GET /google-auth?state=\(token)&code=\(token) HTTP/1.1"
        XCTAssertEqual(LoopbackListener.code(fromRequestLine: line, flowId: token), token)
        XCTAssertNil(LoopbackListener.code(fromRequestLine: line, flowId: String(repeating: "B", count: 43)))
        XCTAssertNil(LoopbackListener.code(fromRequestLine: "POST /google-auth?state=\(token)&code=\(token) HTTP/1.1", flowId: token))
        XCTAssertTrue(LoopbackListener.isReturn("GET /google-auth?state=\(token) HTTP/1.1", flowId: token))
        XCTAssertNil(LoopbackListener.code(fromRequestLine: "GET /google-auth?state=\(token) HTTP/1.1", flowId: token))
    }
}

final class ApiProxyTests: XCTestCase {
    func testForwardsToTheServerAsItsOwnOrigin() {
        let proxy = ApiProxy(server: Server.parse("https://example.com")!)
        var request = URLRequest(url: URL(string: "wbd://example.com/api/sync/v4/space/s1?x=1")!)
        request.httpMethod = "PUT"
        request.setValue("wbd://example.com", forHTTPHeaderField: "Origin")
        request.setValue("wbd://example.com/spaces/s1", forHTTPHeaderField: "Referer")
        request.setValue("session=1", forHTTPHeaderField: "Cookie")
        request.setValue("Bearer t", forHTTPHeaderField: "Authorization")
        request.httpBody = Data("{}".utf8)

        let forwarded = proxy.makeRequest(request)!
        XCTAssertEqual(forwarded.url?.absoluteString, "https://example.com/api/sync/v4/space/s1?x=1")
        XCTAssertEqual(forwarded.httpMethod, "PUT")
        XCTAssertEqual(forwarded.value(forHTTPHeaderField: "Origin"), "https://example.com")
        XCTAssertEqual(forwarded.value(forHTTPHeaderField: "Referer"), "https://example.com/spaces/s1")
        XCTAssertNil(forwarded.value(forHTTPHeaderField: "Cookie"))
        XCTAssertEqual(forwarded.value(forHTTPHeaderField: "Authorization"), "Bearer t")
        XCTAssertEqual(forwarded.httpBody, Data("{}".utf8))
    }

    func testReadsStreamedBodies() {
        let proxy = ApiProxy(server: Server.parse("https://example.com")!)
        var request = URLRequest(url: URL(string: "wbd://example.com/api/upload")!)
        request.httpMethod = "POST"
        let bytes = Data((0..<200_000).map { UInt8($0 % 251) })
        request.httpBodyStream = InputStream(data: bytes)
        XCTAssertEqual(proxy.makeRequest(request)?.httpBody, bytes)
    }
}

final class SharedTaskTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1000)

    func testFirstLineIsTheTitle() {
        let item = SharedTask.make(text: "Buy milk\nand eggs\n", url: "https://shop.example", now: now, id: "i1")
        XCTAssertEqual(item, SharedItem(id: "i1", title: "Buy milk", text: "and eggs", url: "https://shop.example", sharedAt: 1_000_000))
    }

    func testALinkAloneIsItsOwnTitle() {
        let item = SharedTask.make(text: nil, url: "https://example.com", now: now, id: "i1")
        XCTAssertEqual(item?.title, "https://example.com")
        XCTAssertNil(item?.url)
        XCTAssertNil(SharedTask.make(text: "  ", url: nil, now: now))
    }

    func testQueueRoundTrip() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        try ShareQueue.add(SharedItem(id: "b", title: "B", text: nil, url: nil, sharedAt: 2), to: dir)
        try ShareQueue.add(SharedItem(id: "a", title: "A", text: nil, url: nil, sharedAt: 1), to: dir)
        XCTAssertEqual(ShareQueue.all(in: dir).map(\.id), ["a", "b"])
        ShareQueue.remove(ids: ["a", "../b"], in: dir)
        XCTAssertEqual(ShareQueue.all(in: dir).map(\.id), ["b"])
    }
}

final class NativeSQLiteTests: XCTestCase {
    private var path: String!

    override func setUp() {
        path = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).sqlite").path
    }

    override func tearDown() {
        for suffix in ["", "-wal", "-shm"] { try? FileManager.default.removeItem(atPath: path + suffix) }
    }

    private func request(_ sql: String, _ params: [Any] = [], before: [String] = [], json: [Int] = []) -> String {
        let data = try! JSONSerialization.data(
            withJSONObject: ["sql": sql, "params": params, "before": before, "json": json]
        )
        return String(decoding: data, as: UTF8.self)
    }

    private func rows(_ json: NSString) -> [[Any]] {
        try! JSONSerialization.jsonObject(with: Data((json as String).utf8)) as! [[Any]]
    }

    func testRunsStatementsSentAheadAndRoundTripsValues() throws {
        let connection = try Connection(path: path)
        _ = try connection.run(request("CREATE TABLE t (id TEXT PRIMARY KEY, n INTEGER, f REAL, k BLOB)"))
        _ = try connection.run(request(
            "INSERT INTO t VALUES (?, ?, ?, ?)", ["a", 3, 1.5, ["$b": "cGIA"]],
            before: ["BEGIN TRANSACTION", "SAVEPOINT w"]
        ))
        _ = try connection.run(request("COMMIT", before: ["RELEASE w"]))

        let result = rows(try connection.run(request("SELECT id, n, f, k FROM t")))
        XCTAssertEqual(result.count, 1)
        XCTAssertEqual(result[0][0] as? String, "a")
        XCTAssertEqual(result[0][1] as? Int, 3)
        XCTAssertEqual(result[0][2] as? Double, 1.5)
        XCTAssertEqual((result[0][3] as? [String: String])?["$b"], "cGIA")
    }

    func testWritesValidJSONForAnyTextAndEmbedsJSONColumns() throws {
        let connection = try Connection(path: path)
        _ = try connection.run(request("CREATE TABLE t (id TEXT PRIMARY KEY, data TEXT, f REAL)"))
        let tricky = "q\"b\\s/\n\t\u{01}é東\u{2028}😀"
        _ = try connection.run(request("INSERT INTO t VALUES (?, ?, ?)", [tricky, #"{"title":"a\"b","n":[1,2.5]}"#, 1e-7]))
        _ = try connection.run(request("INSERT INTO t VALUES (?, ?, ?)", ["z", NSNull(), 1e21]))

        let result = rows(try connection.run(request("SELECT id, data, f FROM t ORDER BY id", json: [1])))
        XCTAssertEqual(result.count, 2)
        XCTAssertEqual(result[0][0] as? String, tricky)
        let data = try XCTUnwrap(result[0][1] as? [String: Any])
        XCTAssertEqual(data["title"] as? String, "a\"b")
        XCTAssertEqual(data["n"] as? [Double], [1, 2.5])
        XCTAssertEqual(result[0][2] as? Double, 1e-7)
        XCTAssertTrue(result[1][1] is NSNull)
        XCTAssertEqual(result[1][2] as? Double, 1e21)
        XCTAssertEqual(rows(try connection.run(request("SELECT id FROM t WHERE 0"))).count, 0)
    }

    func testKeepsSQLiteErrorTextForTheDriver() throws {
        let connection = try Connection(path: path)
        _ = try connection.run(request("CREATE TABLE t (id TEXT PRIMARY KEY)"))
        _ = try connection.run(request("INSERT INTO t VALUES (?)", ["a"]))
        XCTAssertThrowsError(try connection.run(request("INSERT INTO t VALUES (?)", ["a"]))) {
            XCTAssertTrue($0.localizedDescription.contains("UNIQUE constraint failed: t.id"))
        }
        XCTAssertThrowsError(try connection.run(request("ROLLBACK"))) {
            XCTAssertTrue($0.localizedDescription.contains("no transaction is active"))
        }
    }

    func testRefusesToAttachOtherFiles() throws {
        let connection = try Connection(path: path)
        let other = path + "-other"
        defer { try? FileManager.default.removeItem(atPath: other) }
        XCTAssertThrowsError(try connection.run(request("ATTACH DATABASE '\(other)' AS other")))
        XCTAssertThrowsError(try connection.run(request("SELECT 1", before: ["ATTACH DATABASE '\(other)' AS other"])))
    }

    func testClosingRollsBackWhatThePageLeftOpen() throws {
        let connection = try Connection(path: path)
        _ = try connection.run(request("CREATE TABLE t (id TEXT PRIMARY KEY)"))
        _ = try connection.run(request("INSERT INTO t VALUES (?)", ["a"], before: ["BEGIN TRANSACTION"]))
        connection.close()

        let reopened = try Connection(path: path)
        XCTAssertEqual(rows(try reopened.run(request("SELECT count(*) FROM t")))[0][0] as? Int, 0)
        _ = try reopened.run(request("INSERT INTO t VALUES (?)", ["b"], before: ["BEGIN TRANSACTION"]))
        _ = try reopened.run(request("COMMIT"))
    }
}

final class SchemeHandlerBuildTests: XCTestCase {
    func testTheRunningPageKeepsItsChunksWhileANewBuildLoads() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let a = root.appendingPathComponent("a"), b = root.appendingPathComponent("b")
        for (dir, files) in [(a, ["index.html", "old-1.js"]), (b, ["index.html", "new-2.js"])] {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            for file in files { try Data(file.utf8).write(to: dir.appendingPathComponent(file)) }
        }
        let server = Server.parse("https://example.com")!
        let handler = SchemeHandler(server: server, store: AssetStore(server: server, root: root), buildDir: a)
        handler.runningBuildDir = a
        handler.buildDir = b

        XCTAssertEqual(handler.buildFile("index.html"), b.appendingPathComponent("index.html"))
        XCTAssertEqual(handler.buildFile("new-2.js"), b.appendingPathComponent("new-2.js"))
        XCTAssertEqual(handler.buildFile("old-1.js"), a.appendingPathComponent("old-1.js"))
        handler.runningBuildDir = nil
        XCTAssertNil(handler.buildFile("old-1.js"))
    }
}

final class BuildSwitchTests: XCTestCase {
    private let a = URL(fileURLWithPath: "/builds/a")
    private let b = URL(fileURLWithPath: "/builds/b")
    // Held so the two identifiers can't share a reused address.
    private let navigations = (NSObject(), NSObject())
    private var first: ObjectIdentifier { ObjectIdentifier(navigations.0) }
    private var second: ObjectIdentifier { ObjectIdentifier(navigations.1) }

    func testAFailedReloadAfterAnUpdateKeepsTheRunningBuild() {
        var builds = BuildSwitch(committed: a)
        XCTAssertEqual(builds.start(first, latest: b), b)
        XCTAssertEqual(builds.fail(first), a)
        XCTAssertEqual(builds.committed, a)

        XCTAssertEqual(builds.start(second, latest: b), b)
        builds.commit(second)
        XCTAssertEqual(builds.committed, b)
        XCTAssertEqual(builds.start(first, latest: nil), b)
    }

    func testAnOlderLoadFailingDoesNotUndoANewerOne() {
        var builds = BuildSwitch(committed: a)
        _ = builds.start(first, latest: b)
        _ = builds.start(second, latest: b)
        XCTAssertEqual(builds.fail(first), b)
        builds.commit(second)
        XCTAssertEqual(builds.committed, b)
    }
}

final class ScrollClampTests: XCTestCase {
    func testPageThatFitsCannotBeLiftedForTheKeyboard() {
        let screen = CGSize(width: 390, height: 500)
        XCTAssertEqual(ScrollClamp.offset(CGPoint(x: 0, y: 120), content: screen, bounds: screen), .zero)
    }

    func testTallPageStillScrollsWithinItsEnd() {
        let bounds = CGSize(width: 390, height: 500)
        let content = CGSize(width: 390, height: 800)
        XCTAssertEqual(ScrollClamp.offset(CGPoint(x: 0, y: 200), content: content, bounds: bounds), CGPoint(x: 0, y: 200))
        XCTAssertEqual(ScrollClamp.offset(CGPoint(x: -5, y: 450), content: content, bounds: bounds), CGPoint(x: 0, y: 300))
    }
}
