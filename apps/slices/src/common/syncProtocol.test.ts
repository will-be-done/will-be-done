import { describe, expect, it } from "vitest";
import {
  isSupportedSyncVersion,
  SYNC_VERSION_UNSUPPORTED,
  UnsupportedSyncVersionError,
} from "./syncProtocol";

describe("sync protocol version", () => {
  it("accepts only version 16", () => {
    expect(isSupportedSyncVersion(16)).toBe(true);
    expect(isSupportedSyncVersion(15)).toBe(false);
    expect(isSupportedSyncVersion(14)).toBe(false);
    expect(isSupportedSyncVersion(13)).toBe(false);
    expect(isSupportedSyncVersion(12)).toBe(false);
    expect(isSupportedSyncVersion(11)).toBe(false);
    expect(isSupportedSyncVersion(10)).toBe(false);
    expect(isSupportedSyncVersion(9)).toBe(false);
    expect(isSupportedSyncVersion(8)).toBe(false);
    expect(isSupportedSyncVersion(7)).toBe(false);
    expect(isSupportedSyncVersion(6)).toBe(false);
    expect(isSupportedSyncVersion(5)).toBe(false);
    expect(isSupportedSyncVersion(4)).toBe(false);
    expect(isSupportedSyncVersion(undefined)).toBe(false);
    expect(isSupportedSyncVersion(0)).toBe(false);
    expect(isSupportedSyncVersion(1)).toBe(false);
    expect(isSupportedSyncVersion(2)).toBe(false);
    expect(isSupportedSyncVersion(3)).toBe(false);
  });

  it("provides machine-readable compatibility data", () => {
    const error = new UnsupportedSyncVersionError(null);
    expect(error.data).toEqual({
      code: SYNC_VERSION_UNSUPPORTED,
      received: null,
      minimum: 16,
      maximum: 16,
    });
  });
});
