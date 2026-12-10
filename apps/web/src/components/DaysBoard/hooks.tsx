import { State } from "@/utils/State.ts";
import { getDMY } from "@will-be-done/slices/space";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

const dateState = new State(new Date());
setInterval(() => {
  dateState.set(new Date());
}, 60 * 1000);

export const useCurrentDMY = () => {
  const [date, setDate] = useState(() => getDMY(new Date()));

  useEffect(
    () =>
      dateState.subscribe((value) => {
        setDate(getDMY(value));
      }),
    [],
  );

  return date;
};

export const useCurrentDate = () => {
  const [date, setDate] = useState(() => new Date());

  useEffect(
    () =>
      dateState.subscribe((value) => {
        setDate(value);
      }),
    [],
  );

  return date;
};

// Per-day override of the default: empty days other than today are hidden.
export type HiddenDays = {
  hiddenDays: Record<string, boolean>;
  setIsHidden: (dailyListId: string, value: boolean) => void;
};

export const useHiddenDays = create<HiddenDays>()(
  persist(
    (set) => ({
      hiddenDays: {},
      setIsHidden: (dailyListId: string, value: boolean) => {
        set((state) => ({
          hiddenDays: { ...state.hiddenDays, [dailyListId]: value },
        }));
      },
    }),
    {
      name: "day-visibility",
      storage: createJSONStorage(() => localStorage),
    },
  ),
);
