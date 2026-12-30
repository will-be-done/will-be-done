import { useEffect } from "react";
import { create } from "zustand";

// Kept in memory only: what this screen has revealed blurs again on reload,
// when the window loses focus, and once nothing on screen shows it.
const useRevealedStore = create<{ ids: ReadonlySet<string> }>(() => ({
  ids: new Set(),
}));

const shownCounts = new Map<string, number>();

export const revealSensitive = (id: string) => {
  const { ids } = useRevealedStore.getState();
  if (!ids.has(id)) useRevealedStore.setState({ ids: new Set(ids).add(id) });
};

const concealSensitive = (id: string) => {
  const { ids } = useRevealedStore.getState();
  if (!ids.has(id)) return;
  const next = new Set(ids);
  next.delete(id);
  useRevealedStore.setState({ ids: next });
};

const concealAll = () => {
  if (useRevealedStore.getState().ids.size > 0) {
    useRevealedStore.setState({ ids: new Set() });
  }
};

if (typeof window !== "undefined") {
  window.addEventListener("blur", concealAll);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) concealAll();
  });
}

export const useIsConcealed = (id: string, sensitive: boolean | undefined) => {
  useEffect(() => {
    if (!sensitive) return;
    shownCounts.set(id, (shownCounts.get(id) ?? 0) + 1);
    return () => {
      const count = (shownCounts.get(id) ?? 1) - 1;
      if (count > 0) {
        shownCounts.set(id, count);
        return;
      }
      shownCounts.delete(id);
      // A view moving the item (drag and drop, a re-keyed list) remounts it
      // in the same commit, so only conceal if it is still gone after that.
      queueMicrotask(() => {
        if (!shownCounts.has(id)) concealSensitive(id);
      });
    };
  }, [id, sensitive]);

  return useRevealedStore((state) => !!sensitive && !state.ids.has(id));
};
