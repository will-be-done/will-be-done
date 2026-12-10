// Public links read as `/shared#token=…`. Like invites, the token stays in the
// fragment so it never reaches server logs, and is captured before router
// tracing and analytics see the URL.
const storageKey = "will-be-done:guest-links";

let openedToken: string | null = null;

if (window.location.pathname === "/shared" && window.location.hash) {
  openedToken = new URLSearchParams(window.location.hash.slice(1)).get("token");
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
}

export const getOpenedGuestToken = () => openedToken;

export const publicLinkUrl = (token: string) =>
  `${window.location.origin}/shared#token=${token}`;

// Public links opened in this browser, by space, so a reload or a link inside
// the space still opens it as a guest.
const readLinks = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(storageKey) ?? "{}") as Record<
      string,
      string
    >;
  } catch {
    return {};
  }
};

const memoryLinks = readLinks();

export const guestTokenOf = (spaceId: string): string | undefined =>
  memoryLinks[spaceId];

export const guestSpaceOf = (token: string) =>
  Object.keys(memoryLinks).find((spaceId) => memoryLinks[spaceId] === token);

export function rememberGuestLink(spaceId: string, token: string) {
  memoryLinks[spaceId] = token;
  try {
    localStorage.setItem(storageKey, JSON.stringify(memoryLinks));
  } catch {
    // Without storage the link still works in this tab.
  }
}
