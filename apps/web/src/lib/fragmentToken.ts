// Invite and public links carry their token in the URL fragment, which never
// reaches the server. It is taken out before router tracing and analytics see
// the URL.
export function takeFragmentToken(pathname: string): string | null {
  if (window.location.pathname !== pathname || !window.location.hash)
    return null;
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
  return token;
}
