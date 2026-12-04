import { cn } from "@/lib/utils.ts";
import { isProjectColor } from "@will-be-done/slices/space";
import { projectTintStyle } from "@/components/ProjectView/projectColor.ts";
import { type CalendarEvent } from "./calendarModel";

// The stripe shows the nature; a project color, when set, takes the fill of
// tasks still to do, as on cards.
const natureClass = (event: CalendarEvent) =>
  cn(
    event.nature === "red"
      ? "border-l-rose-400"
      : event.nature === "green"
        ? "border-l-emerald-400"
        : "border-l-slate-500",
    !event.isDone && isProjectColor(event.projectColor)
      ? "bg-project-tint"
      : event.nature === "red"
        ? "bg-nature-red"
        : event.nature === "green"
          ? "bg-nature-green"
          : "bg-panel-tinted",
  );

export const cardStyle = (event: CalendarEvent) =>
  event.isProjected || event.isDone
    ? undefined
    : projectTintStyle(event.projectColor);

export const cardClass = (
  event: CalendarEvent,
  isFocused: boolean,
  canDrag: boolean,
) =>
  cn(
    "select-none rounded-md border-l-[3px] text-left text-content outline-none",
    event.isProjected
      ? "border border-dashed border-content-tinted/25 text-content-tinted/70"
      : natureClass(event),
    canDrag ? "cursor-grab active:cursor-grabbing" : "cursor-default",
    event.isDone && "opacity-50",
    isFocused && "ring-1 ring-accent",
  );
