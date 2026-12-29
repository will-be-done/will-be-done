import { create } from "zustand";

// Kept in memory only: what this screen has revealed blurs again on reload.
const useRevealedStore = create<{ ids: ReadonlySet<string> }>(() => ({
  ids: new Set(),
}));

export const revealSensitive = (id: string) => {
  const { ids } = useRevealedStore.getState();
  if (!ids.has(id)) useRevealedStore.setState({ ids: new Set(ids).add(id) });
};

export const useIsConcealed = (id: string, sensitive: boolean | undefined) =>
  useRevealedStore((state) => !!sensitive && !state.ids.has(id));
