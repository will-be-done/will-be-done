import { takeFragmentToken } from "./fragmentToken";
import { serverOrigin } from "./shell";

// Public links read as `/shared#token=…`.
const storageKey = "will-be-done:guest-links";

const openedToken = takeFragmentToken("/shared");

export const getOpenedGuestToken = () => openedToken;

export const publicLinkUrl = (token: string) =>
  `${serverOrigin()}/shared#token=${token}`;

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
