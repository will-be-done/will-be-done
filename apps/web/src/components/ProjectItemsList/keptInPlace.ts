import { create } from "zustand";
import { v } from "@will-be-done/hyperdb";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import {
  isTask,
  projectSectionItemById,
  projectSectionItemsForDisplay,
  projectSectionType,
  type ItemForDisplay,
} from "@will-be-done/slices/space";
import { selector } from "@/store/builders.ts";
import { useGlobalListener } from "@/components/GlobalListener/hooks.tsx";
import {
  parseColumnKey,
  useFocusStore,
  type FocusKey,
} from "@/store/focusSlice.ts";

type Kept = { focusKey: FocusKey; itemId: string; sectionId: string };

// An item moved to another project stays in the column it left while it keeps
// focus, so it can still be edited there.
export const useKeptInPlace = create<{ kept: Kept | null }>()(() => ({
  kept: null,
}));

export const keepInPlace = (focusKey: FocusKey) => {
  const sectionId = document
    .querySelector(`[data-focusable-key="${focusKey}"]`)
    ?.closest(`[data-column-model-type="${projectSectionType}"]`)
    ?.getAttribute("data-column-model-id");
  if (!sectionId) return;

  useKeptInPlace.setState({
    kept: { focusKey, itemId: parseColumnKey(focusKey).id, sectionId },
  });
};

// The section a kept item is shown in, so siblings are created there.
export const keptSectionOf = (itemId: string) => {
  const { kept } = useKeptInPlace.getState();
  return kept?.itemId === itemId ? kept.sectionId : undefined;
};

// Clicks in the details panel and in popovers or dialogs opened from it act on
// the kept item, so they keep it.
const keepsKeptItem = (target: Element, kept: Kept) =>
  !!target.closest(
    [
      `[data-focusable-key="${kept.focusKey}"]`,
      '[data-testid="item-details-panel"]',
      "[data-radix-popper-content-wrapper]",
      '[role="dialog"]',
      '[role="menu"]',
      '[role="listbox"]',
    ].join(","),
  );

useFocusStore.subscribe(({ focusItemKey }) => {
  const { kept } = useKeptInPlace.getState();
  if (
    kept &&
    (!focusItemKey || parseColumnKey(focusItemKey).id !== kept.itemId)
  ) {
    useKeptInPlace.setState({ kept: null });
  }
});

const keptItemForDisplay = selector({
  name: "keptItemForDisplay",
  args: { id: v.string() },
  handler: function* ({ id }) {
    const item = yield* projectSectionItemById({ id });
    if (!item) return undefined;

    const [display] = yield* projectSectionItemsForDisplay({
      items: [item],
      listItems: [item],
    });
    return display;
  },
});

const insertSorted = (
  list: ItemForDisplay[],
  display: ItemForDisplay,
  comesBefore: (a: ItemForDisplay, b: ItemForDisplay) => boolean,
) => {
  const index = list.findIndex((other) => comesBefore(display, other));
  return index === -1
    ? [...list, display]
    : [...list.slice(0, index), display, ...list.slice(index)];
};

// Moving keeps an item's order token and toggle time, so it sorts back into
// the spot it left. The done list is cut to doneLimit with the kept item in it.
export const useWithKeptItem = (
  section: { id: string; projectId: string },
  todo: ItemForDisplay[],
  done: ItemForDisplay[],
  doneLimit: number,
) => {
  const kept = useKeptInPlace((s) =>
    s.kept?.sectionId === section.id ? s.kept : null,
  );
  const { data: display } = useAsyncSelector({
    selector: keptItemForDisplay,
    args: { id: kept?.itemId ?? "" },
    enabled: !!kept,
  });

  useGlobalListener("mousedown", (e: MouseEvent) => {
    if (!kept || e.defaultPrevented || !(e.target instanceof Element)) return;
    if (keepsKeptItem(e.target, kept)) return;
    if (useFocusStore.getState().focusItemKey === kept.focusKey) {
      useFocusStore.getState().resetFocus();
    }
  });

  if (
    !kept ||
    !display ||
    display.item.id !== kept.itemId ||
    // Back in this project, it shows in its own section.
    display.project.id === section.projectId
  ) {
    return { todo, done: done.slice(0, doneLimit) };
  }

  const { item } = display;
  if (!isTask(item) || item.state !== "done") {
    return {
      todo: insertSorted(
        todo,
        display,
        (a, b) => a.item.orderToken < b.item.orderToken,
      ),
      done: done.slice(0, doneLimit),
    };
  }

  const shownDone = insertSorted(
    done,
    display,
    (a, b) =>
      isTask(a.item) &&
      isTask(b.item) &&
      a.item.lastToggledAt > b.item.lastToggledAt,
  ).slice(0, doneLimit);
  return {
    todo,
    done: shownDone.includes(display)
      ? shownDone
      : [...shownDone.slice(0, doneLimit - 1), display],
  };
};
