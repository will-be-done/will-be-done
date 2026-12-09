import { describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/react";
import { initSentry, shouldEnableSentry } from "./instrument";
import { authUtils } from "./lib/auth";

vi.mock("@sentry/react", () => ({
  init: vi.fn(),
  setUser: vi.fn(),
  tanstackRouterBrowserTracingIntegration: vi.fn(),
}));
vi.mock("./lib/trpc", () => ({ resetWsClient: vi.fn() }));
vi.mock("./lib/analytics", () => ({ resetWebAnalytics: vi.fn() }));

describe("Sentry activation", () => {
  it("enables Sentry when a DSN is configured", () => {
    expect(shouldEnableSentry("https://public@example.com/1")).toBe(true);
  });

  it("does not enable Sentry without a DSN", () => {
    expect(shouldEnableSentry(undefined)).toBe(false);
    expect(shouldEnableSentry("  ")).toBe(false);
  });
});

it("reports only the current authenticated account ID", () => {
  vi.stubEnv("VITE_SENTRY_DSN", "https://public@example.com/1");
  const storage = new Map<string, string>([
    ["auth_token", "first-token"],
    ["user_id", "first"],
  ]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  const window = new EventTarget();
  vi.stubGlobal("window", window);

  try {
    expect(initSentry({} as Parameters<typeof initSentry>[0])).toBe(true);
    expect(Sentry.setUser).toHaveBeenLastCalledWith({ id: "first" });

    authUtils.setSession({ token: "second-token", userId: "second" });
    expect(Sentry.setUser).toHaveBeenLastCalledWith({ id: "second" });

    authUtils.signOut();
    expect(Sentry.setUser).toHaveBeenLastCalledWith(null);

    storage.set("auth_token", "other-tab-token");
    storage.set("user_id", "other-tab");
    window.dispatchEvent(new Event("storage"));
    expect(Sentry.setUser).toHaveBeenLastCalledWith({ id: "other-tab" });
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
