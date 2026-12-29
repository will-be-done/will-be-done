// The bridge the iOS app injects as window.mobileShell
// (apps/ios/WillBeDone/Web/Bridge.swift). The web app runs at a local
// wbd://<server-host> origin there, so anything addressed to the server or to
// other people uses serverOrigin. Methods added after version 1 must be
// optional, and the web app checks for them: an installed app can be older
// than the web build it downloads.

export type SharedItem = {
  id: string;
  title: string;
  text?: string;
  url?: string;
  sharedAt: number;
};

export type WidgetSnapshot = {
  // yyyy-MM-dd of the day shown; the widget ignores a snapshot of another day.
  date: string;
  spaceId: string;
  spaceName?: string;
  tasks: { id: string; title: string; done: boolean }[];
  total: number;
  doneCount: number;
  updatedAt: number;
};

// SQLite files in the app, used instead of IndexedDB. A request is
// JSON {sql, params}; the answer is the rows as a JSON array. Blobs travel as
// {"$b": base64}.
export interface MobileShellSQLite {
  open(name: string): Promise<number>;
  run(handle: number, request: string): Promise<string>;
}

export interface MobileShellAPI {
  readonly version: number;
  readonly platform: "ios";
  // https://host[:port] of the server the app connects to.
  readonly serverOrigin: string;
  runGoogleAuth(url: string): Promise<string | null>;
  cancelGoogleAuth(flowId: string): Promise<void>;
  // Set by builds whose runGoogleAuth accepts OIDC launch URLs too.
  readonly oidcSignIn?: true;
  // Downloads the server's newest web build; true when the page should reload
  // into it.
  updateWebApp(): Promise<boolean>;
  changeServer(): Promise<void>;
  // null clears the widget, as on sign-out.
  publishWidget(snapshot: WidgetSnapshot | null): Promise<void>;
  takeSharedItems(): Promise<SharedItem[]>;
  // Removes shared items once they became tasks.
  ackSharedItems(ids: string[]): Promise<void>;
  readonly sqlite?: MobileShellSQLite;
  // A light tap, as when a task is marked done.
  haptic?(): Promise<void>;
}
