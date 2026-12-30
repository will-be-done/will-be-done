import { useMemo } from "react";
import { richTextMarkdownToPlainText } from "@will-be-done/slices/common";
import { endOfDay, startOfDay } from "date-fns";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import {
  dailyEntryType,
  datedEntriesByDates,
  getDMY,
  isDailyOrCoarser,
  projectsOfProjectSections,
  taskTemplateType,
  taskTemplateUpcomingOccurrences,
} from "@will-be-done/slices/space";
import { buildFocusKey } from "@/store/focusSlice.ts";
import { type CalendarEvent, sortDayEvents } from "./calendarModel";

// Sorted events per "yyyy-MM-dd" date, including upcoming template
// occurrences.
export function useCalendarEvents(dates: Date[]): Map<string, CalendarEvent[]> {
  const dmys = useMemo(() => dates.map((date) => getDMY(date)), [dates]);

  const { data: rows = [] } = useAsyncSelector({
    selector: datedEntriesByDates,
    args: { dates: dmys },
    placeholderData: (previous) => previous ?? [],
  });
  const projectSectionIds = useMemo(
    () => [...new Set(rows.map(({ task }) => task.projectSectionId))],
    [rows],
  );
  const { data: projectsBySection = {} } = useAsyncSelector({
    selector: projectsOfProjectSections,
    args: { projectSectionIds },
    placeholderData: (previous) => previous ?? {},
  });
  const { data: occurrences = [] } = useAsyncSelector({
    selector: taskTemplateUpcomingOccurrences,
    args: {
      fromDate: startOfDay(dates[0]!).getTime(),
      toDate: endOfDay(dates[dates.length - 1]!).getTime(),
    },
    placeholderData: (previous) => previous ?? [],
  });

  return useMemo(() => {
    const byDate = new Map<string, CalendarEvent[]>(
      dmys.map((date) => [date, []]),
    );

    for (const { date, entry, task } of rows) {
      byDate.get(date)?.push({
        key: entry.id,
        taskId: task.id,
        focusKey: buildFocusKey(entry.id, dailyEntryType),
        date,
        title: richTextMarkdownToPlainText(task.title, "title"),
        ...(task.sensitive ? { sensitiveId: task.id } : {}),
        nature: task.nature,
        projectColor: projectsBySection[task.projectSectionId]?.color ?? null,
        time: entry.time ?? null,
        durationMinutes: task.durationMinutes ?? null,
        isDone: task.state === "done",
        isProjected: false,
        templateId: null,
      });
    }

    for (const occurrence of occurrences) {
      const { template } = occurrence;
      byDate.get(occurrence.date)?.push({
        key: `projected-${occurrence.id}`,
        taskId: occurrence.id,
        // A template can occur several times in view; keys must be unique.
        focusKey: buildFocusKey(template.id, taskTemplateType, occurrence.date),
        date: occurrence.date,
        title: richTextMarkdownToPlainText(template.title, "title"),
        ...(template.sensitive ? { sensitiveId: template.id } : {}),
        nature: template.nature,
        projectColor: null,
        time: occurrence.time,
        durationMinutes: template.durationMinutes ?? null,
        isDone: false,
        isProjected: true,
        templateId: isDailyOrCoarser(template.repeatRule) ? template.id : null,
      });
    }

    for (const [date, events] of byDate) {
      byDate.set(date, sortDayEvents(events));
    }
    return byDate;
  }, [dmys, rows, projectsBySection, occurrences]);
}
