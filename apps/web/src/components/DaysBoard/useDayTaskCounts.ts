import { useMemo } from "react";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import { datedEntriesByDates } from "@will-be-done/slices/space";

export type DayTaskCounts = { todo: number; done: number };

const noRows: never[] = [];

// Scheduled task counts per "yyyy-MM-dd" date.
export const useDayTaskCounts = (dmys: string[]) => {
  const { data: rows = noRows } = useAsyncSelector({
    selector: datedEntriesByDates,
    args: { dates: dmys },
    placeholderData: (previous) => previous ?? noRows,
  });

  return useMemo(() => {
    const counts = new Map<string, DayTaskCounts>();
    for (const { date, task } of rows) {
      const count = counts.get(date) ?? { todo: 0, done: 0 };
      count[task.state] += 1;
      counts.set(date, count);
    }
    return counts;
  }, [rows]);
};
