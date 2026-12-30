# iOS app

A SwiftUI shell around `WKWebView`. The web app is the only engine; Swift adds the
server picker, Google sign-in, the share extension, and the Today widget. Decisions
and their reasons: [the proposal](../../docs/proposals/2026-12-23-feat-ios-app.md).

## How it runs

- The app downloads the selected server's web build (listed in `shell-manifest.json`,
  written by `apps/web/shellManifest.ts`) and serves it from `wbd://<server-host>/`
  (`Web/SchemeHandler.swift`). A build becomes current only after every file matched
  its hash, so a cut-off download never runs. It checks for a new build on launch and
  on foreground; the new build runs on the next load.
- `/api` requests are forwarded to the server (`Web/ApiProxy.swift`). The tRPC WebSocket
  connects to the server directly.
- WebKit drops `Blob`, `FormData`, and stream bodies on custom-scheme requests, so the
  injected script turns them into an `ArrayBuffer` before `fetch` (`Web/Bridge.swift`).
  An upload added with `XMLHttpRequest` would need the same treatment.
- Local databases are SQLite files per server (`Web/NativeSQLite.swift`), reached through
  `window.mobileShell.sqlite` by HyperDB's SQLite driver (`apps/web/src/store/nativeSqliteDriver.ts`).
  Each statement is one bridge round trip, so keep statements few. A Debug build launched with
  `-wbdBench` compares it with IndexedDB and writes the result to `Documents/bench.json`.
- `window.mobileShell` (typed in `apps/slices/src/mobile.ts`) is the only bridge. Bump
  its `version` when a method changes shape.
- The share extension and the widget talk to the app through files in the App Group
  `group.app.willbedone` (`Shared/AppGroup.swift`).

A server that predates the app answers `shell-manifest.json` with `index.html`; the
setup screen reports it as unsupported.

## Build

The Xcode project is generated from `project.yml` with
[XcodeGen](https://github.com/yonaskolb/XcodeGen) and not checked in.

```sh
cd apps/ios
xcodegen generate
xcodebuild test -project WillBeDone.xcodeproj -scheme WillBeDone \
  -destination 'platform=iOS Simulator,name=iPhone 16 Pro'
```

To try it against a local API, serve the built web app from the API
(`pnpm --filter @will-be-done/web build`, then copy or link `apps/web/dist` to
`apps/api/public`) and enter `http://localhost:<port>` on the setup screen. Plain HTTP
is allowed only for local addresses.

Signing on a device needs your team: `xcodebuild ... WBD_DEVELOPMENT_TEAM=<team id>`.
`WBD_VERSION` and `WBD_BUILD_NUMBER` set the marketing version and build number.

## TestFlight

The release workflow uploads a build on `v*` tags when these repository secrets exist:

| Secret                        | What                                            |
| ----------------------------- | ----------------------------------------------- |
| `APPLE_TEAM_ID`               | Developer team ID                               |
| `APP_STORE_CONNECT_KEY_ID`    | App Store Connect API key ID (App Manager role) |
| `APP_STORE_CONNECT_ISSUER_ID` | Issuer ID of that key                           |
| `APP_STORE_CONNECT_KEY`       | The `.p8` key, base64-encoded                   |

Signing is automatic through the API key, so the App IDs
`app.willbedone.WillBeDone`, `.ShareExtension`, and `.TodayWidget` and the App Group
`group.app.willbedone` must exist in the team, and the app must exist in App Store
Connect.
