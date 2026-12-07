import { useMemo } from "react";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import {
  dailyTaskCountsInRange,
  type DailyTaskCounts,
} from "@will-be-done/slices/space";

export type DayTaskCounts = Pick<DailyTaskCounts, "todo" | "done">;

const noRows: DailyTaskCounts[] = [];

// Scheduled task counts per "yyyy-MM-dd" date from `from` through `to`.
export const useDayTaskCounts = (from: string, to: string) => {
  const { data: rows = noRows } = useAsyncSelector({
    selector: dailyTaskCountsInRange,
    args: { from, to },
    placeholderData: (previous) => previous ?? noRows,
  });

  return useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);
};
