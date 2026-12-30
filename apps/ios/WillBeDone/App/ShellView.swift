import SafariServices
import SwiftUI
import WebKit

struct ShellView: UIViewControllerRepresentable {
    let server: Server
    let buildDir: URL
    @ObservedObject var model: AppModel

    func makeUIViewController(context: Context) -> WebViewController {
        WebViewController(server: server, buildDir: buildDir, model: model)
    }

    func updateUIViewController(_ controller: WebViewController, context: Context) {
        if let path = model.pendingPath {
            DispatchQueue.main.async { model.pendingPath = nil }
            controller.open(path: path)
        }
    }

    static func dismantleUIViewController(_ controller: WebViewController, coordinator: ()) {
        controller.tearDown()
    }
}

/// Hosts the web app. Only the server's local origin stays in the web view; every other
/// link opens outside, so the bridge never meets a foreign page.
final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, BridgeHost {
    let server: Server
    let model: AppModel
    private let store: AssetStore
    private let handler: SchemeHandler
    private var builds: BuildSwitch
    private let sqlite: NativeSQLite
    private var webView: WKWebView!
    private var scrollObservations: [NSKeyValueObservation] = []

    init(server: Server, buildDir: URL, model: AppModel) {
        self.server = server
        self.model = model
        store = AssetStore(server: server)
        handler = SchemeHandler(server: server, store: store, buildDir: buildDir)
        builds = BuildSwitch(committed: buildDir)
        sqlite = NativeSQLite(server: server)
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "LaunchBackground")

        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(handler, forURLScheme: Server.scheme)
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let bridge = Bridge(server: server, host: self, sqlite: sqlite)
        config.userContentController.addUserScript(bridge.userScript)
        config.userContentController.addScriptMessageHandler(bridge, contentWorld: .page, name: Bridge.handlerName)

        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = view.backgroundColor
        webView.scrollView.backgroundColor = view.backgroundColor
        webView.allowsBackForwardNavigationGestures = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        // The page fills the screen and scrolls inside its own areas; the document must not rubber-band.
        webView.scrollView.bounces = false
        // The web view already ends at the keyboard, yet WebKit still scrolls past the page's
        // end to reveal a focused field, which lifts the whole page; keep the offset in range.
        let scrollView = webView.scrollView
        scrollObservations = [
            scrollView.observe(\.contentOffset) { view, _ in MainActor.assumeIsolated { ScrollClamp.apply(view) } },
            scrollView.observe(\.contentSize) { view, _ in MainActor.assumeIsolated { ScrollClamp.apply(view) } },
        ]
        #if DEBUG
        webView.isInspectable = true
        #endif
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
        ])
        // Edge to edge: the page pads itself with env(safe-area-inset-*).
        view.keyboardLayoutGuide.usesBottomSafeArea = false

        let path = model.pendingPath ?? "/"
        model.pendingPath = nil
        webView.load(URLRequest(url: url(for: path)))
        store.removeBuilds(except: Set([builds.committed, store.currentBuildDir].compactMap { $0?.lastPathComponent }))
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if let webView { ScrollClamp.apply(webView.scrollView) }
    }

    private func url(for path: String) -> URL {
        URL(string: path, relativeTo: server.appOrigin)?.absoluteURL ?? server.appOrigin
    }

    func open(path: String) {
        webView?.load(URLRequest(url: url(for: path)))
    }

    /// The shell is going away (a server change): release its databases and their locks.
    func tearDown() {
        webView?.stopLoading()
        sqlite.closeAll()
    }

    // MARK: BridgeHost

    func updateWebApp() async throws -> Bool {
        _ = try await model.update(server)
        // The page reloads right after this answer; the new document picks up the new build.
        guard let dir = store.currentBuildDir else { return false }
        return dir != builds.committed
    }

    func changeServer() {
        model.changeServer()
    }

    // MARK: Navigation

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if server.isAppURL(url) || url.absoluteString == "about:blank" || url.scheme == "blob" || url.scheme == "data" {
            if action.shouldPerformDownload { return decisionHandler(.download) }
            return decisionHandler(.allow)
        }
        decisionHandler(.cancel)
        openOutside(url)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = Downloads.shared
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = Downloads.shared
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        sqlite.closeAll()
        webView.reload()
    }

    #if DEBUG
    private var benchStarted = false

    /// `-wbdBench` runs the storage benchmark once the page has settled and prints its result.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard ProcessInfo.processInfo.arguments.contains("-wbdBench"), !benchStarted else { return }
        benchStarted = true
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 6_000_000_000)
            let output: String
            do {
                let result = try await webView.callAsyncJavaScript(
                    "return JSON.stringify(await window.__storageBench())", contentWorld: .page)
                output = "\(result ?? "nil")"
            } catch {
                output = "ERROR \(error)"
            }
            print("WBD_BENCH \(output)")
            let file = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("bench.json")
            try? output.write(to: file, atomically: true, encoding: .utf8)
        }
    }
    #endif

    /// A new document starts: the old page's connections, and any transaction it left
    /// open, go with it.
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        builds.commit(navigation.map(ObjectIdentifier.init))
        handler.runningBuildDir = nil
        sqlite.closeAll()
    }

    /// A new document runs the newest downloaded build. Same-document navigations don't get
    /// here, so a running page keeps loading its lazy files from the build it started on.
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        handler.runningBuildDir = builds.committed
        handler.buildDir = builds.start(navigation.map(ObjectIdentifier.init), latest: store.currentBuildDir)
    }

    /// The load never replaced the running page, which keeps its own build.
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handler.buildDir = builds.fail(navigation.map(ObjectIdentifier.init))
        if handler.buildDir == builds.committed { handler.runningBuildDir = nil }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url {
            if server.isAppURL(url), let remote = server.remoteURL(for: url) {
                openOutside(remote)
            } else {
                openOutside(url)
            }
        }
        return nil
    }

    private func openOutside(_ url: URL) {
        guard let scheme = url.scheme?.lowercased() else { return }
        if scheme == "http" || scheme == "https" {
            present(SFSafariViewController(url: url), animated: true)
        } else if ["mailto", "tel", "sms"].contains(scheme) {
            UIApplication.shared.open(url)
        }
    }

    // MARK: Panels (window.alert, confirm, prompt)

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(alert.textFields?.first?.text) })
        present(alert, animated: true)
    }
}

enum ScrollClamp {
    @MainActor static func apply(_ view: UIScrollView) {
        let clamped = offset(view.contentOffset, content: view.contentSize, bounds: view.bounds.size)
        if clamped != view.contentOffset { view.contentOffset = clamped }
    }

    static func offset(_ offset: CGPoint, content: CGSize, bounds: CGSize) -> CGPoint {
        CGPoint(
            x: min(max(offset.x, 0), max(content.width - bounds.width, 0)),
            y: min(max(offset.y, 0), max(content.height - bounds.height, 0))
        )
    }
}
