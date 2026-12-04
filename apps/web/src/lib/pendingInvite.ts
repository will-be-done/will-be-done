// Capture before router tracing/analytics initialize. Fragments never reach
// the server. The token is kept until it is used, so it survives signing up
// or logging in first.
const storageKey = "will-be-done:pending-invite";

const read = () => {
  try {
    return localStorage.getItem(storageKey);
  } catch {
    return null;
  }
};

let token = read();

if (window.location.pathname === "/invite" && window.location.hash) {
  const fromLink = new URLSearchParams(window.location.hash.slice(1)).get(
    "token",
  );
  if (fromLink) {
    token = fromLink;
    try {
      localStorage.setItem(storageKey, fromLink);
    } catch {
      // Without storage the invite still works in this tab.
    }
  }
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
}

export function getPendingInviteToken() {
  return token;
}

export function clearPendingInviteToken() {
  token = null;
  try {
    localStorage.removeItem(storageKey);
  } catch {
    // Nothing to clear.
  }
}
