import { resetWsClient } from "./trpc";
import { queryClient } from "./query";
import { resetWebAnalytics } from "./analytics";

const AUTH_TOKEN_KEY = "auth_token";
const USER_ID_KEY = "user_id";
const LAST_USED_SPACE_ID_KEY = "space_id";
const SPACE_NAMES_KEY = "space_names_map";
const authListeners = new Set<() => void>();

function notifyAuthListeners() {
  for (const listener of authListeners) listener();
}

export const authUtils = {
  getToken: (): string | null => {
    return localStorage.getItem(AUTH_TOKEN_KEY);
  },
  setSession: ({ token, userId }: { token: string; userId: string }): void => {
    localStorage.setItem(AUTH_TOKEN_KEY, token);
    localStorage.setItem(USER_ID_KEY, userId);
    notifyAuthListeners();
    // The socket authenticates once, by the token in its URL.
    resetWsClient();
  },
  getUserId: (): string | null => {
    return localStorage.getItem(USER_ID_KEY);
  },

  getLastUsedSpaceId: (): string | null => {
    return localStorage.getItem(LAST_USED_SPACE_ID_KEY);
  },
  setLastUsedSpaceId: (spaceId: string): void => {
    localStorage.setItem(LAST_USED_SPACE_ID_KEY, spaceId);
    notifyAuthListeners();
  },

  removeLastUsedSpaceId: (): void => {
    localStorage.removeItem(LAST_USED_SPACE_ID_KEY);
    notifyAuthListeners();
  },

  signOut: (): void => {
    resetWebAnalytics();
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(USER_ID_KEY);
    authUtils.removeLastUsedSpaceId();
    void window.mobileShell?.publishWidget(null).catch(() => {});
    queryClient.clear();
    // Reset WebSocket to force reconnection with new auth state
    resetWsClient();
  },

  subscribe: (listener: () => void): (() => void) => {
    authListeners.add(listener);
    return () => authListeners.delete(listener);
  },
  // Changes whenever the user signs in, signs out, or switches accounts.
  sessionId: (): string =>
    `${authUtils.getUserId() ?? ""}:${authUtils.getToken() ?? ""}`,
  getSnapshot: (): string => {
    return [
      authUtils.getToken() ?? "",
      authUtils.getUserId() ?? "",
      authUtils.getLastUsedSpaceId() ?? "",
    ].join("\0");
  },

  // It's a bit hacky, but it works for now
  setSpaceNames: (spaces: { spaceId: string; name: string }[]): void => {
    const map = JSON.parse(
      localStorage.getItem(SPACE_NAMES_KEY) ?? "{}",
    ) as Record<string, string>;
    for (const { spaceId, name } of spaces) {
      map[spaceId] = name;
    }
    localStorage.setItem(SPACE_NAMES_KEY, JSON.stringify(map));
  },
  getSpaceName: (spaceId: string): string | null => {
    const map = JSON.parse(
      localStorage.getItem(SPACE_NAMES_KEY) ?? "{}",
    ) as Record<string, string>;
    return map[spaceId] ?? null;
  },

  isAuthenticated: (): boolean => {
    return (
      !!localStorage.getItem(AUTH_TOKEN_KEY) &&
      !!localStorage.getItem(USER_ID_KEY)
    );
  },
};
