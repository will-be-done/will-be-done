import { expect, it, vi } from "vitest";
import {
  buildFocusKey,
  focusElementByKey,
  useFocusStore,
} from "./focusSlice.ts";

it("keeps shortcuts disabled until every overlay enables them again", () => {
  const { disableFocus, enableFocus } = useFocusStore.getState();

  disableFocus();
  disableFocus();
  enableFocus();
  expect(useFocusStore.getState().isFocusDisabled).toBe(true);

  enableFocus();
  expect(useFocusStore.getState().isFocusDisabled).toBe(false);
});

it("ignores a focus request after its row unmounts", () => {
  vi.stubGlobal("document", { querySelectorAll: () => [] });
  try {
    expect(() =>
      focusElementByKey(buildFocusKey("deleted", "task")),
    ).not.toThrow();
  } finally {
    vi.unstubAllGlobals();
  }
});
