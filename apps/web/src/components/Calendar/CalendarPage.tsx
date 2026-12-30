import { useCallback, useMemo, useRef } from "react";
import { format, parse, startOfDay } from "date-fns";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  useAsyncDispatch,
  useAsyncSelector,
} from "@will-be-done/hyperdb/react";
import {
  inboxProjectId,
  scheduleTask,
  setDailyEntryTime,
  timelineBackgroundParentId,
  updateTask,
  updateTemplate,
} from "@will-be-done/slices/space";
import { cn } from "@/lib/utils.ts";
import { buildFocusKey } from "@/store/focusSlice.ts";
import { TooltipProvider } from "@/components/ui/tooltip";
import { NavBar } from "@/components/NavBar/NavBar";
import { SyncIndicator } from "@/components/Sidebar/SyncIndicator";
import { ItemDetails } from "@/components/ItemDetails/ItemDetails.tsx";
import { useCurrentDMY } from "@/components/DaysBoard/hooks.tsx";
import { Route } from "@/routes/spaces.$spaceId.tsx";
import {
  type CalendarView,
  calendarTitle,
  calendarViews,
  shiftAnchor,
  visibleDates,
} from "./calendarModel";
import { type DragCommit, useCalendarDrag } from "./calendarDrag";
import { useCalendarEvents } from "./useCalendarEvents";
import { useExternalEvents } from "@/components/ExternalEvents/useExternalEvents.ts";
import { RefreshCalendarsButton } from "@/components/ExternalEvents/RefreshCalendarsButton.tsx";
import {
  type DayActions,
  MonthCell,
  PlanCell,
  WeekdayHeader,
} from "./DayCells";
import { TimeGridView } from "./TimeGridView";
import { EventTitle } from "./CalendarCard";
import { useExternalTaskDrop } from "./useExternalTaskDrop";
import { focusCardOnceShown, useCalendarKeys } from "./useCalendarKeys";
import { ProjectsSplit } from "@/components/ProjectView/ProjectsSplit.tsx";
import { WithStash } from "@/components/Stash/WithStash.tsx";
import { ScrollArea } from "@/components/ui/scroll-area";
import { openQuickAdd } from "@/components/QuickAdd/quickAddStore";
import {
  BackgroundButton,
  SurfaceBackground,
} from "@/components/Background/Background.tsx";
import {
  backdropProps,
  useBackground,
} from "@/components/Background/useBackground.ts";

const viewLabels: Record<CalendarView, string> = {
  day: "Day",
  week: "Week",
  month: "Month",
  plan: "Plan",
};

const urlDate = (date: Date) => format(date, "yyyy-MM-dd");

// Panels for the header controls, only over a background image.
const backdropPillClass =
  "in-data-backdrop:rounded-lg in-data-backdrop:bg-panel-tinted in-data-backdrop:px-1.5 in-data-backdrop:ring-1 in-data-backdrop:ring-ring";

const navButtonClass =
  "flex h-8 items-center justify-center rounded-md px-2 text-sm text-content-tinted transition-colors hover:bg-white/5 hover:text-content";

export const CalendarPage = ({
  anchor,
  view,
  projectId,
}: {
  anchor: Date;
  view: CalendarView;
  projectId: string;
}) => {
  const spaceId = Route.useParams().spaceId;
  const navigate = useNavigate();
  const dispatch = useAsyncDispatch();
  const today = useCurrentDMY();
  // The calendar shares the timeline's background.
  const background = useBackground(timelineBackgroundParentId);
  const { data: inboxId = "" } = useAsyncSelector({
    selector: inboxProjectId,
    args: {},
  });

  const days = useMemo(() => visibleDates(view, anchor), [view, anchor]);
  const visibleDays = useMemo(
    () => ({
      from: startOfDay(days[0]!).getTime(),
      to: startOfDay(days[days.length - 1]!).getTime(),
    }),
    [days],
  );
  const eventsByDate = useCalendarEvents(days);
  const externalByDate = useExternalEvents(days);

  const onCommit: DragCommit = useCallback(
    ({ event, mode, target, durationMinutes }) => {
      if (event.templateId !== null) {
        const template =
          mode === "resize"
            ? durationMinutes !== event.durationMinutes && { durationMinutes }
            : target?.time !== undefined &&
              target.time !== event.time && { time: target.time };
        return template
          ? dispatch(updateTemplate({ id: event.templateId, template }))
          : undefined;
      }
      if (mode === "resize") {
        return durationMinutes !== event.durationMinutes
          ? dispatch(
              updateTask({ id: event.taskId, task: { durationMinutes } }),
            )
          : undefined;
      }
      if (!target) return;

      if (target.date !== event.date) {
        return dispatch(
          scheduleTask({
            taskId: event.taskId,
            date: target.date,
            position: "append",
            // Month and plan cells keep the time.
            ...(target.time === undefined ? {} : { time: target.time }),
          }),
        );
      }
      if (target.time !== undefined && target.time !== event.time) {
        return dispatch(
          setDailyEntryTime({ taskId: event.taskId, time: target.time }),
        );
      }
    },
    [dispatch],
  );

  const onCreate = useCallback((date: string, time: string | null) => {
    openQuickAdd({
      date: parse(date, "yyyy-MM-dd", new Date()),
      time,
      location: "calendar",
      onCreated: (entry) => {
        if (entry) {
          focusCardOnceShown(buildFocusKey(entry.id, entry.type), () => {});
        }
      },
    });
  }, []);

  const onOpenDay = useCallback(
    (date: Date) => {
      void navigate({
        to: "/spaces/$spaceId/calendar/$date",
        params: { spaceId, date: urlDate(date) },
        search: { view: "day", projectId },
      });
    },
    [navigate, spaceId, projectId],
  );

  const actions: DayActions = useMemo(
    () => ({ onCommit, onCreate, onOpenDay }),
    [onCommit, onCreate, onOpenDay],
  );

  const linkTo = (date: Date, nextView: CalendarView = view) => ({
    to: "/spaces/$spaceId/calendar/$date" as const,
    params: { spaceId, date: urlDate(date) },
    search: { view: nextView, projectId },
  });

  const ProjectLink = useCallback(
    // eslint-disable-next-line react-x/no-nested-component-definitions
    ({
      children,
      projectId: linkProjectId,
      className,
      ref,
    }: {
      children?: React.ReactNode;
      projectId: string;
      className?: string;
      ref?: React.Ref<HTMLAnchorElement>;
    }) => (
      <Link
        to="/spaces/$spaceId/calendar/$date"
        params={{ spaceId, date: urlDate(anchor) }}
        search={{ view, projectId: linkProjectId }}
        className={className}
        ref={ref}
      >
        {children}
      </Link>
    ),
    [spaceId, anchor, view],
  );

  const bodyRef = useRef<HTMLDivElement>(null);
  useExternalTaskDrop(bodyRef, onCommit);
  useCalendarKeys({ view, days, eventsByDate, externalByDate, onCreate });

  return (
    <div
      {...backdropProps(background)}
      className="relative isolate flex h-full w-full"
    >
      <SurfaceBackground current={background} />
      <ProjectsSplit
        topClassName="flex min-h-0 flex-col pr-(--details-inset)"
        projectLink={ProjectLink}
        selectedProjectId={projectId === "inbox" ? inboxId : projectId}
        timelineDays={visibleDays}
      >
        {/* The nav sits flush in the top-left corner, like on the projects
            and timeline pages, so it does not jump when switching views.
            The title and the controls wrap onto their own lines rather than
            shrinking, so a phone shows all of them. */}
        <header className="flex min-h-14 shrink-0 flex-wrap items-start gap-x-2 pr-4 pb-2">
          <div className="[app-region:no-drag]">
            <NavBar spaceId={spaceId} />
          </div>
          <h1 className="mt-2 flex h-8 min-w-fit flex-1 items-center pl-1.5 text-lg font-semibold text-content">
            <span
              className={cn(
                "truncate px-2 in-data-backdrop:py-0.5",
                backdropPillClass,
              )}
            >
              {calendarTitle(view, anchor, new Date())}
            </span>
          </h1>

          {/* Phones center the controls on their own lines below the title. */}
          <div className="mt-2 ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-2 [app-region:no-drag] max-sm:w-full max-sm:justify-center">
            <div className="flex items-center max-sm:w-full max-sm:justify-center">
              <div className={cn("flex items-center", backdropPillClass)}>
                <Link
                  {...linkTo(shiftAnchor(view, anchor, -1))}
                  className={navButtonClass}
                  aria-label="Previous"
                >
                  <ChevronLeft className="h-4 w-4" />
                </Link>
                <Link {...linkTo(new Date())} className={navButtonClass}>
                  Today
                </Link>
                <Link
                  {...linkTo(shiftAnchor(view, anchor, 1))}
                  className={navButtonClass}
                  aria-label="Next"
                >
                  <ChevronRight className="h-4 w-4" />
                </Link>
              </div>
            </div>

            <div className="flex rounded-lg p-0.5 ring-1 ring-white/10 in-data-backdrop:bg-panel-tinted in-data-backdrop:ring-ring">
              {calendarViews.map((v) => (
                <Link
                  key={v}
                  {...linkTo(anchor, v)}
                  className={cn(
                    "rounded-md px-3 py-1 text-sm transition-colors",
                    v === view
                      ? "bg-white/10 font-medium text-content"
                      : "text-content-tinted hover:text-content",
                  )}
                >
                  {viewLabels[v]}
                </Link>
              ))}
            </div>

            <div className={cn("flex items-center gap-x-1", backdropPillClass)}>
              <BackgroundButton
                parentId={timelineBackgroundParentId}
                current={background}
              />
              <RefreshCalendarsButton
                spaceId={spaceId}
                className={navButtonClass}
              />
              <TooltipProvider>
                <SyncIndicator />
              </TooltipProvider>
            </div>
          </div>
        </header>

        <WithStash reserveButton>
          <ScrollArea
            ref={bodyRef}
            rootClassName="min-h-0 flex-1"
            className="flex px-4 pb-4"
          >
            {/* Seven day columns stay readable; narrow windows scroll sideways. */}
            <div
              className={cn(
                "flex min-h-0 flex-1 flex-col in-data-backdrop:rounded-xl in-data-backdrop:bg-column-panel in-data-backdrop:shadow-lg",
                view !== "day" && "min-w-[52rem]",
              )}
            >
              {view === "month" || view === "plan" ? (
                <>
                  <WeekdayHeader days={days.slice(0, 7)} />
                  <div
                    className="grid min-h-0 flex-1 grid-cols-7 border-l border-white/5"
                    style={{
                      gridTemplateRows: `repeat(${days.length / 7}, minmax(0, 1fr))`,
                    }}
                  >
                    {days.map((day) => {
                      const events = eventsByDate.get(urlDate(day)) ?? [];
                      const external = externalByDate.get(urlDate(day)) ?? [];
                      return view === "month" ? (
                        <MonthCell
                          key={day.getTime()}
                          day={day}
                          anchor={anchor}
                          today={today}
                          events={events}
                          external={external}
                          actions={actions}
                        />
                      ) : (
                        <PlanCell
                          key={day.getTime()}
                          day={day}
                          today={today}
                          events={events}
                          external={external}
                          actions={actions}
                        />
                      );
                    })}
                  </div>
                </>
              ) : (
                <TimeGridView
                  days={days}
                  today={today}
                  eventsByDate={eventsByDate}
                  externalByDate={externalByDate}
                  actions={actions}
                />
              )}
            </div>
          </ScrollArea>
        </WithStash>
      </ProjectsSplit>

      {/* Phones open details full screen instead. */}
      <div className="absolute inset-y-0 right-0 hidden sm:block">
        <ItemDetails />
      </div>
      <DragGhost />
    </div>
  );
};

// Follows the pointer while dragging over day cells; the time grid draws its
// own preview block instead.
const DragGhost = () => {
  const drag = useCalendarDrag((s) => s.drag);
  if (!drag || drag.isNative || drag.mode !== "move" || drag.target?.time) {
    return null;
  }

  return (
    <div
      className="pointer-events-none fixed z-[2000] max-w-56 truncate rounded-md border border-accent bg-panel px-2 py-1 text-xs text-content shadow-lg"
      style={{ left: drag.x + 12, top: drag.y + 8 }}
    >
      <EventTitle event={drag.event} />
    </div>
  );
};
