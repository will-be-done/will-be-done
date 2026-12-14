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
import {
  parseColumnKey,
  useFocusStore,
  type FocusKey,
} from "@/store/focusSlice.ts";

type Kept = { itemId: string; sectionId: string };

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
    kept: { itemId: parseColumnKey(focusKey).id, sectionId },
  });
};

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
// the spot it left.
export const useWithKeptItem = (
  sectionId: string,
  todo: ItemForDisplay[],
  done: ItemForDisplay[],
) => {
  const kept = useKeptInPlace((s) =>
    s.kept?.sectionId === sectionId ? s.kept : null,
  );
  const { data: display } = useAsyncSelector({
    selector: keptItemForDisplay,
    args: { id: kept?.itemId ?? "" },
    enabled: !!kept,
  });

  if (
    !kept ||
    !display ||
    display.item.id !== kept.itemId ||
    display.section.id === sectionId
  ) {
    return { todo, done };
  }

  const { item } = display;
  if (isTask(item) && item.state === "done") {
    return {
      todo,
      done: insertSorted(
        done,
        display,
        (a, b) =>
          isTask(a.item) &&
          isTask(b.item) &&
          a.item.lastToggledAt > b.item.lastToggledAt,
      ),
    };
  }

  return {
    todo: insertSorted(
      todo,
      display,
      (a, b) => a.item.orderToken < b.item.orderToken,
    ),
    done,
  };
};
