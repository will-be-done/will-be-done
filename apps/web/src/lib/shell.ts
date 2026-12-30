// The server's origin. Inside the iOS app the page runs at a local wbd://
// origin, so links for other people and the WebSocket use the bridge's value.
export function serverOrigin(): string {
  return window.mobileShell?.serverOrigin ?? window.location.origin;
}

// Inside the iOS app the web view fills the screen, under the status bar and
// the home indicator; layouts keep clear of them with `safe-area-p`.
export function coverShellViewport() {
  if (!window.mobileShell) return;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (meta && !meta.content.includes("viewport-fit")) {
    meta.content += ", viewport-fit=cover";
  }
}

export function serverHost(): string {
  return new URL(serverOrigin()).host;
}
