import { createJSONStorage, persist } from "zustand/middleware";
import { create } from "zustand";
import { useIsMobile } from "@/hooks/use-mobile.ts";

const DEFAULT_WIDTH = 288;
const MIN_WIDTH = 240;
const MAX_WIDTH = 380;

export const useItemDetailsOpen = create<{
  isOpen: boolean;
  toggle: () => void;
  setOpen: (v: boolean) => void;
}>()(
  persist(
    (set) => ({
      isOpen: false,
      toggle: () => set((s) => ({ isOpen: !s.isOpen })),
      setOpen: (v: boolean) => set({ isOpen: v }),
    }),
    {
      name: "item-details-open",
      storage: createJSONStorage(() => localStorage),
    },
  ),
);

export const useItemDetailsSize = create<{
  width: number;
  setWidth: (value: number) => void;
}>()(
  persist(
    (set) => ({
      width: DEFAULT_WIDTH,
      setWidth: (value: number) => {
        set({
          width: Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, value)),
        });
      },
    }),
    {
      name: "item-details-size",
      storage: createJSONStorage(() => localStorage),
    },
  ),
);

export const useItemDetailsEditRequest = create<{
  request: { itemId: string; field: "description"; nonce: number } | null;
  editDescription: (itemId: string) => void;
  clearRequest: () => void;
}>()((set) => ({
  request: null,
  editDescription: (itemId: string) =>
    set({
      request: {
        itemId,
        field: "description",
        nonce: Date.now(),
      },
    }),
  clearRequest: () => set({ request: null }),
}));

// How far the floating details panel reaches over the page from the right.
// Pages set it as --details-inset so their controls stay clear of the panel.
export const useItemDetailsInset = () => {
  const width = useItemDetailsSize((s) => s.width);
  const isOpen = useItemDetailsOpen((s) => s.isOpen);
  const isMobile = useIsMobile();
  return isOpen && !isMobile ? width : 0;
};

export const detailsInsetStyle = (inset: number) =>
  ({ "--details-inset": `${inset}px` }) as React.CSSProperties;
