# iOS app

## Problem

On iPhone, Will Be Done is only an installed PWA. A PWA can't receive the share
sheet or show a home-screen widget. A plain web-view wrapper that loads the server URL
starts only online, because WKWebView runs service workers only for app-bound domains
fixed at build time, which rules out self-hosted servers.

## Scope

In: a hand-written SwiftUI app around `WKWebView` in `apps/ios` that serves the web app
locally, Google sign-in, a share extension, and a read-only Today widget.

Out: native SwiftUI screens, push and reminders, Face ID, Android, iPad-specific layout,
and the store listing.

## Decisions

- The web app stays the only engine. Swift holds no task logic, so behaviour can't drift
  between platforms.
- The app serves the web app from `wbd://<server-host>/` through a `WKURLSchemeHandler`,
  with files downloaded from the server. This gives offline cold start on any server, and
  one origin per server keeps each server's local storage separate.
- Local databases are SQLite files in the app (`NativeSQLite.swift`), not IndexedDB. HyperDB's
  SQLite driver runs over the bridge, one JSON message per statement, with `BEGIN`,
  `SAVEPOINT`, and `RELEASE` sent along with the next statement. Swift writes the reply JSON
  itself and embeds the stored row JSON as is, so rows are not encoded twice. On the
  simulator it halved bulk writes (a first sync) and cut a full scan from 30 to 18 ms, while
  small edits cost three round trips (about 0.6 ms). The app has no released installs, so nothing migrates; an install that ran
  on IndexedDB downloads its spaces again.
- `/api/*` is proxied natively, so the web app's relative URLs keep working unchanged.
- tRPC's WebSocket connects to the server directly, because a scheme handler can't carry
  sockets.
- The build emits `shell-manifest.json` (build id, plus each file's sha256). The app
  downloads a build into a new folder, verifies the hashes, and switches atomically. A
  partial download never runs.
- When sync reports "update required", the web app asks the shell to update before
  reloading, so it never reloads into the same old build.
- The web view fills the screen, under the status bar and home indicator. Inside the shell
  the page opts into `viewport-fit=cover`, and layouts pad themselves with `safe-area-p`, so
  backgrounds reach the edges while controls stay clear. Outside the shell the insets are 0.
- The service worker is off inside the shell, since the shell does the caching and two
  caches would disagree.
- Links meant for other people use the bridge's server origin. `wbd://` means nothing
  outside the app.
- `window.mobileShell` is a versioned TypeScript interface in `apps/slices/src/mobile.ts`,
  like `desktop.ts`. Codegen waits until native screens need a larger contract.
- Google sign-in reuses the desktop loopback flow in `ASWebAuthenticationSession`, so the
  server doesn't change. Google refuses OAuth inside web views.
- Navigation stays on the `wbd://` origin, and everything else opens in Safari. This keeps
  the bridge away from foreign pages.
- The share extension queues items in the App Group and never opens the app, which keeps
  it App Store-safe and working offline. The app drains the queue into inbox tasks through
  `createTaskInSection`.
- The Today widget is read-only, drawn from JSON the web app publishes for the last used
  space. Completing a task from the widget would need the engine running.
- Bundle `app.willbedone.WillBeDone`, minimum iOS 17, XcodeGen project, macOS CI with
  TestFlight on release tags.

## Resolved

- Request bodies through the scheme handler: strings and `ArrayBuffer`s arrive, but WebKit
  drops `Blob`, `FormData`, and stream bodies. The injected script reads those into an
  `ArrayBuffer` before `fetch` (`Bridge.swift`); attachment uploads and sync chunks were
  verified on the simulator.

## Surfaces

Entry points: the share sheet, widget taps, and links. Web is touched for the bridge and
the origin helpers; the desktop only through the shared Google auth path. Sync is
unchanged, and shared items sync as normal tasks. Docs: `apps/ios/README.md` and
`docs/google-auth.md`.
