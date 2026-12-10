import {
  memo,
  useCallback,
  useLayoutEffect,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  addDays,
  differenceInCalendarDays,
  format,
  startOfDay,
  startOfWeek,
} from "date-fns";
import {
  useAsyncDispatch,
  useDB,
  useAsyncSelector,
  useSelectAsync,
} from "@will-be-done/hyperdb/react";
import {
  createManyDailyListsIfNotPresent,
  createTaskInList,
  type DailyList,
  dailyListsByDates,
  dailyEntryChildrenForDisplay,
  dailyEntryByTaskId,
  doneDailyEntryChildrenForDisplay,
  dailyEntryType,
  dailyListType,
  getDMY,
  inboxProjectId,
  parseDMY,
  timelineBackgroundParentId,
  type TaskTemplateOccurrence,
} from "@will-be-done/slices/space";
import { cn } from "@/lib/utils.ts";
import { buildFocusKey, useFocusStore } from "@/store/focusSlice.ts";
import { PreloadedTaskComp } from "@/components/Task/Task.tsx";
import { ProjectedTaskCard } from "@/components/Task/ProjectedTaskCard.tsx";
import { useUpcomingOccurrences } from "@/components/Task/useUpcomingOccurrences.ts";
import { NavPanel } from "./NavPanel.tsx";
import { useItemDetailsInset } from "@/components/ItemDetails/ItemDetailsStore.ts";
import { useCurrentDMY, useHiddenDays } from "./hooks.tsx";
import { useInfiniteDays, WEEK_GAP } from "./useInfiniteDays.ts";
import { COLUMN_WIDTH, FOLDED_COLUMN_WIDTH } from "../TasksGrid/columnWidth.ts";
import {
  DATA_CHUNK_DAYS,
  OVERSCAN_DAYS,
  countsWindow,
  dataWindowDates,
  eventsRange,
} from "./timelineWindow.ts";
import { TimelineMinimap } from "./TimelineMinimap.tsx";
import { useDayTaskCounts } from "./useDayTaskCounts.ts";
import { ProjectsSplit } from "../ProjectView/ProjectsSplit.tsx";
import { SurfaceBackground } from "@/components/Background/Background.tsx";
import {
  useBackground,
  backdropProps,
  type Background,
} from "@/components/Background/useBackground.ts";
import { useProjectsViewSize } from "../ProjectView/ProjectsViewStore.ts";
import {
  columnPanelClass,
  TasksColumn,
} from "@/components/TasksGrid/TasksGrid.tsx";
import { useHorizontalDragAutoScroll } from "@/components/TasksGrid/useHorizontalDragAutoScroll.ts";
import { Link } from "@tanstack/react-router";
import { Route } from "@/routes/spaces.$spaceId.tsx";
import { onDemandWriteTarget } from "@/store/spaceAccess";
import { asyncDispatch } from "@will-be-done/hyperdb";
import { getStashOpenWidth, useStashOpen, useStashSize } from "./StashStore.ts";
import { ItemDetails } from "@/components/ItemDetails/ItemDetails.tsx";
import { Stash } from "@/components/Stash/Stash.tsx";
import { useGlobalListener } from "@/components/GlobalListener/hooks.tsx";
import { isInputElement } from "@/utils/isInputElement.ts";
import { useItemDetailsOpen } from "@/components/ItemDetails/ItemDetailsStore.ts";
import { captureWebAnalytics } from "@/lib/analytics";
import { DayEventsStrip } from "@/components/ExternalEvents/ExternalEventChip.tsx";
import { useExternalEvents } from "@/components/ExternalEvents/useExternalEvents.ts";
import type { DayExternalEvent } from "@/components/ExternalEvents/externalEventsModel.ts";
import type { DayRange } from "@/components/ProjectItemsList/ProjectItemList.tsx";

const DayHeader = ({
  date,
  isToday,
  count,
}: {
  date: string;
  isToday: boolean;
  count: number;
}) => (
  <>
    <div className="inline-block text-xs text-subheader mr-4">
      {format(parseDMY(date), "dd MMM")}
    </div>
    <div
      className={cn("uppercase text-content text-3xl font-bold ", {
        "text-accent": isToday,
      })}
    >
      {format(parseDMY(date), "EEEE")}
    </div>
    <span
      className="flex items-center justify-center w-5 h-5 rounded-full bg-content-tinted/10 text-[11px] font-semibold tabular-nums text-content-tinted/60 leading-none self-center"
      style={{
        writingMode: "horizontal-tb",
        textOrientation: "initial",
        transform: "rotate(180deg)",
      }}
    >
      {count > 0 ? count : ""}
    </span>
  </>
);

// Stands in for a day until its DailyList exists: cheap to render while
// scrolling, and as wide as the column it becomes, which has no tasks yet.
const DayColumnMock = ({
  date,
  hasContent,
}: {
  date: string;
  hasContent: boolean;
}) => {
  const isToday = useCurrentDMY() === date;

  return (
    <div
      aria-hidden
      className="flex h-full px-1 pt-1"
      style={
        isToday || hasContent ? { minWidth: `${COLUMN_WIDTH}px` } : undefined
      }
    >
      <div className={columnPanelClass}>
        <div
          className="flex w-11 shrink-0 justify-end"
          style={{
            writingMode: "vertical-rl",
            textOrientation: "mixed",
            transform: "rotate(180deg)",
          }}
        >
          <div className="flex pt-3">
            <div className="mb-4 flex">
              <div className="mb-2 size-6" />
            </div>
            <div className="flex gap-3 justify-end flex-shrink-0 p-1">
              <DayHeader date={date} isToday={isToday} count={0} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

const ColumnView = memo(function ColumnView({
  dailyListId,
  date,
  occurrences,
  externalEvents,
  taskCount,
  onTaskAdd,
}: {
  dailyListId: string;
  date: string;
  // From the derived day counts, known before the day's tasks load.
  taskCount: number;
  occurrences: TaskTemplateOccurrence[];
  externalEvents: DayExternalEvent[];
  onTaskAdd: (dailyListId: string) => void;
}) {
  const currentDate = useCurrentDMY();
  const isToday = currentDate === date;

  const { data: itemsForDisplay = [], isPending } = useAsyncSelector({
    selector: dailyEntryChildrenForDisplay,
    args: { dailyListId },
  });

  const { data: doneItemsForDisplay = [], isPending: isDonePending } =
    useAsyncSelector({
      selector: doneDailyEntryChildrenForDisplay,
      args: { dailyListId },
    });

  const hiddenOverride = useHiddenDays(
    (state) => state.hiddenDays[dailyListId],
  );
  const setIsHidden = useHiddenDays((state) => state.setIsHidden);
  // Still a column while its tasks load, so keys and moves don't pass it by.
  const isEmpty =
    !isPending &&
    !isDonePending &&
    itemsForDisplay.length == 0 &&
    doneItemsForDisplay.length == 0 &&
    occurrences.length == 0 &&
    externalEvents.length == 0;
  const hasContent =
    taskCount > 0 ||
    itemsForDisplay.length > 0 ||
    doneItemsForDisplay.length > 0 ||
    occurrences.length > 0 ||
    externalEvents.length > 0;
  const isHidden = hiddenOverride ?? (!hasContent && !isToday);
  const handleHideClick = () => setIsHidden(dailyListId, !isHidden);

  const handleAddClick = () => {
    if (isHidden) {
      setIsHidden(dailyListId, false);
    }

    onTaskAdd(dailyListId);
  };

  return (
    <TasksColumn
      isHidden={isHidden}
      onHideClick={handleHideClick}
      header={
        <DayHeader
          date={date}
          isToday={isToday}
          count={itemsForDisplay.length}
        />
      }
      columnModelId={dailyListId}
      columnModelType={dailyListType}
      onAddClick={handleAddClick}
    >
      <div className="flex flex-col gap-2 w-full pt-0.5 pb-1">
        <DayEventsStrip events={externalEvents} />

        {isEmpty && (
          <button
            type="button"
            onClick={handleAddClick}
            // Lit while keys focus the day, through its column's placeholder.
            className="group/empty flex w-full cursor-pointer flex-col items-center gap-0.5 rounded-lg border border-dashed border-transparent py-3 transition-colors hover:border-content-tinted/20 group-data-placeholder-focused/column:border-accent"
          >
            <span className="text-sm text-content-tinted/40 transition-colors group-hover/empty:text-content-tinted">
              Nothing planned
            </span>
            <span className="text-xs text-content-tinted/25 transition-colors group-hover/empty:text-content-tinted/60">
              Drop a task here or click to add one
            </span>
          </button>
        )}

        {occurrences.map((occurrence) => (
          <ProjectedTaskCard
            key={occurrence.id}
            occurrence={occurrence}
            onAddTask={handleAddClick}
          />
        ))}

        {itemsForDisplay.map((displayData) => {
          return (
            <PreloadedTaskComp
              key={displayData.listItem.id}
              item={displayData.item}
              section={displayData.section}
              listItem={displayData.listItem}
              project={displayData.project}
              lastScheduleTime={displayData.lastScheduleTime}
              scheduledTime={displayData.scheduledTime}
              dailyListId={displayData.dailyList?.id}
              hasCheclistItems={displayData.hasChecklist}
              alwaysShowProject
            />
          );
        })}

        {doneItemsForDisplay.map((displayData) => {
          return (
            <PreloadedTaskComp
              key={displayData.listItem.id}
              item={displayData.item}
              section={displayData.section}
              listItem={displayData.listItem}
              project={displayData.project}
              lastScheduleTime={displayData.lastScheduleTime}
              scheduledTime={displayData.scheduledTime}
              dailyListId={displayData.dailyList?.id}
              hasCheclistItems={displayData.hasChecklist}
              alwaysShowProject
            />
          );
        })}
      </div>
    </TasksColumn>
  );
});

const noDailyLists: DailyList[] = [];
const noExternalEvents: DayExternalEvent[] = [];

const DaysTimeline = ({
  startDate,
  scrollDate,
  onScrollDateChange,
  onVisibleDaysChange,
  onTaskAdd,
  background,
}: {
  startDate: Date;
  scrollDate: Date | undefined;
  onScrollDateChange: (date: Date, replace: boolean) => void;
  onVisibleDaysChange: (days: DayRange) => void;
  onTaskAdd: (dailyListId: string) => void;
  background: Background | undefined;
}) => {
  const isStashOpen = useStashOpen((s) => s.isOpen);
  const stashWidth = useStashSize((s) => s.width);
  const stashTabInset = isStashOpen ? 0 : 32;
  const detailsInset = useItemDetailsInset();

  const urlDay = scrollDate
    ? differenceInCalendarDays(scrollDate, startDate)
    : 0;
  // The day last shown or put in the URL from here; a URL day other than this
  // came from outside (Back, a link) and is scrolled to.
  const shownDay = useRef(urlDay);

  const handleVisibleDaysChange = useCallback(
    (first: number, last: number) => {
      onVisibleDaysChange({
        from: addDays(startDate, first).getTime(),
        to: addDays(startDate, last).getTime(),
      });
      shownDay.current = first;
      if (first !== urlDay) onScrollDateChange(addDays(startDate, first), true);
    },
    [onVisibleDaysChange, onScrollDateChange, startDate, urlDay],
  );
  // Read lazily: the counts' window follows the rendered days.
  const taskCountsRef = useRef<ReturnType<typeof useDayTaskCounts>>(new Map());
  const today = useCurrentDMY();
  // As wide as the day will render before its tasks load.
  const guessDayWidth = useCallback(
    (day: number) => {
      const dayDate = addDays(startDate, day);
      const date = getDMY(dayDate);
      const counts = taskCountsRef.current.get(date);
      const isOpen =
        date === today || (!!counts && counts.todo + counts.done > 0);
      return (
        (isOpen ? COLUMN_WIDTH : FOLDED_COLUMN_WIDTH) +
        (dayDate.getDay() === 1 ? WEEK_GAP : 0)
      );
    },
    [startDate, today],
  );
  const {
    scrollerRef,
    rowRef,
    observeDay,
    rendered,
    rowStyle,
    firstVisible,
    lastVisible,
    scrollToDay,
    scrollByDay,
    scrollBy,
  } = useInfiniteDays({
    overscan: OVERSCAN_DAYS,
    initialDay: urlDay,
    onVisibleDaysChange: handleVisibleDaysChange,
    guessWidth: guessDayWidth,
    // The closed stash's tab and the details panel cover the scroller's edges.
    insets: { left: stashTabInset, right: detailsInset },
  });
  useHorizontalDragAutoScroll(scrollerRef);
  const areaRef = useRef<HTMLDivElement>(null);

  const { from: renderedFrom, to: renderedTo } = rendered;
  const windowDates = useMemo(
    () =>
      dataWindowDates(startDate, {
        from: renderedFrom,
        to: renderedTo,
      }),
    [startDate, renderedFrom, renderedTo],
  );
  const windowTimes = useMemo(
    () => windowDates.map((date) => date.getTime()),
    [windowDates],
  );

  const { data: dailyLists = noDailyLists } = useAsyncSelector({
    selector: dailyListsByDates,
    args: { dates: windowTimes },
    placeholderData: (previous) => previous ?? noDailyLists,
  });
  const dailyListsByDate = useMemo(
    () => new Map(dailyLists.map((dailyList) => [dailyList.date, dailyList])),
    [dailyLists],
  );
  const { from: countsFrom, to: countsTo } = countsWindow(windowDates);
  const taskCounts = useDayTaskCounts(countsFrom, countsTo);
  useLayoutEffect(() => {
    taskCountsRef.current = taskCounts;
  }, [taskCounts]);
  const taskCountOf = (date: string) => {
    const counts = taskCounts.get(date);
    return counts ? counts.todo + counts.done : 0;
  };
  const occurrencesOf = useUpcomingOccurrences(windowDates);
  const externalEventsByDate = useExternalEvents(
    windowDates,
    eventsRange(windowDates, parseDMY(today)),
  );

  const db = useDB();
  const { spaceId } = Route.useParams();
  useEffect(() => {
    void asyncDispatch(
      onDemandWriteTarget(db, spaceId),
      createManyDailyListsIfNotPresent({ dates: windowTimes }),
    );
  }, [db, spaceId, windowTimes]);

  const scrollToShownDay = (day: number) => {
    shownDay.current = day;
    scrollToDay(day, Math.abs(day - firstVisible) <= DATA_CHUNK_DAYS * 2);
  };
  const jumpTo = (date: Date) => {
    scrollToShownDay(differenceInCalendarDays(date, startDate));
    onScrollDateChange(date, false);
  };
  const followUrl = useEffectEvent((day: number) => {
    if (day !== shownDay.current) scrollToShownDay(day);
  });
  useEffect(() => followUrl(urlDay), [urlDay]);

  const eventsOn = (date: string) => {
    const events = externalEventsByDate.get(date);
    // Shared when empty, so the column memo holds as the window moves.
    return events?.length ? events : noExternalEvents;
  };

  const days = Array.from(
    { length: rendered.to - rendered.from + 1 },
    (_, i) => rendered.from + i,
  );

  return (
    <>
      <div
        data-focus-region-direction="row"
        className="relative max-h-full h-full overflow-x-clip"
      >
        <Stash />
        <div
          className="h-full"
          style={{
            paddingLeft: `${isStashOpen ? getStashOpenWidth(stashWidth) : 0}px`,
            transition: "padding-left 200ms ease-out",
          }}
        >
          <div ref={areaRef} className="relative h-full">
            <div
              ref={scrollerRef}
              id="timeline-days"
              className="h-full overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              // Padding, so days scroll on under the closed stash's tab.
              style={{
                paddingLeft: `${stashTabInset}px`,
                // Keeps days scrolled into view, as on focus, clear of it.
                scrollPaddingLeft: `${stashTabInset}px`,
                scrollPaddingRight: `${detailsInset}px`,
                transition: "padding-left 200ms ease-out",
              }}
            >
              <div
                ref={rowRef}
                className="relative flex h-full w-max"
                style={rowStyle}
              >
                {days.map((day) => {
                  const dayDate = addDays(startDate, day);
                  const date = getDMY(dayDate);
                  const dailyList = dailyListsByDate.get(date);

                  return (
                    <div
                      key={day}
                      data-day={day}
                      ref={observeDay}
                      // Days scrolled off to the left sit behind the open
                      // stash, so h from the first visible day reaches it.
                      data-focus-skip={
                        (isStashOpen && day < firstVisible) || undefined
                      }
                      className="relative h-full w-min shrink-0"
                      style={
                        dayDate.getDay() === 1
                          ? { paddingLeft: WEEK_GAP }
                          : undefined
                      }
                    >
                      {dayDate.getDay() === 1 && (
                        <div
                          className="pointer-events-none absolute top-2 left-0 flex justify-center"
                          style={{ width: WEEK_GAP }}
                        >
                          <div className="flex w-6 justify-center rounded-lg bg-black/20 py-3 ring-1 ring-white/10 backdrop-blur-md">
                            <span
                              className="text-xs font-semibold uppercase tracking-wider text-white/80 whitespace-nowrap"
                              style={{
                                writingMode: "vertical-rl",
                                transform: "rotate(180deg)",
                              }}
                            >
                              {/* A week belongs to the month of its Monday. */}
                              Week {Math.ceil(dayDate.getDate() / 7)} ·{" "}
                              {format(dayDate, "MMM")}
                            </span>
                          </div>
                        </div>
                      )}
                      {dailyList ? (
                        <ColumnView
                          dailyListId={dailyList.id}
                          date={date}
                          occurrences={occurrencesOf(date)}
                          externalEvents={eventsOn(date)}
                          taskCount={taskCountOf(date)}
                          onTaskAdd={onTaskAdd}
                        />
                      ) : (
                        <DayColumnMock
                          date={date}
                          hasContent={
                            taskCountOf(date) > 0 ||
                            occurrencesOf(date).length > 0 ||
                            eventsOn(date).length > 0
                          }
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
            <TimelineMinimap
              areaRef={areaRef}
              scrollerRef={scrollerRef}
              scrollBy={scrollBy}
              scrollToDay={(day) => scrollToDay(day, false)}
              startDate={startDate}
              firstVisible={firstVisible}
              lastVisible={lastVisible}
              onJump={(day) => jumpTo(addDays(startDate, day))}
              coveredWidth={stashTabInset + detailsInset}
            />
          </div>
        </div>
      </div>
      <NavPanel
        date={addDays(startDate, firstVisible)}
        onPrevious={() => scrollByDay(-1)}
        onNext={() => scrollByDay(1)}
        onToday={() => jumpTo(startOfWeek(new Date(), { weekStartsOn: 1 }))}
        onPickDate={jumpTo}
        background={background}
      />
    </>
  );
};

export const Board = ({
  selectedDate,
  scrollDate,
  onScrollDateChange,
  selectedProjectId,
}: {
  selectedDate: Date;
  scrollDate: Date | undefined;
  onScrollDateChange: (date: Date, replace: boolean) => void;
  selectedProjectId: string;
}) => {
  const startDate = useMemo(() => startOfDay(selectedDate), [selectedDate]);
  const dispatch = useAsyncDispatch();
  const select = useSelectAsync();
  const { data: inboxId = "" } = useAsyncSelector({
    selector: inboxProjectId,
    args: {},
  });
  const [visibleDays, setVisibleDays] = useState<DayRange>();
  const setStashOpen = useStashOpen((s) => s.setOpen);
  const setItemDetailsOpen = useItemDetailsOpen((s) => s.setOpen);
  const setProjectsViewHidden = useProjectsViewSize(
    (s) => s.setProjectsViewHidden,
  );

  const handleVisibleDaysChange = useCallback((days: DayRange) => {
    setVisibleDays((previous) =>
      previous?.from === days.from && previous.to === days.to ? previous : days,
    );
  }, []);

  const handleAddTask = useCallback(
    (dailyListId: string) => {
      void (async () => {
        const task = await dispatch(
          createTaskInList({
            dailyListId,
            projectId: inboxId,
            listPosition: "prepend",
            sectionPosition: "prepend",
          }),
        );
        captureWebAnalytics({
          name: "task_created",
          properties: {
            creation_method: "add_button",
            location: "daily_list",
          },
        });

        const entry = await select({
          selector: dailyEntryByTaskId,
          args: { taskId: task.id },
        });
        if (!entry) return;

        useFocusStore
          .getState()
          .editByKey(buildFocusKey(entry.id, dailyEntryType));
      })();
    },
    [dispatch, inboxId, select],
  );

  useGlobalListener("keydown", (e: KeyboardEvent) => {
    const focusState = useFocusStore.getState();
    const noModifiers = !(e.shiftKey || e.ctrlKey || e.metaKey || e.altKey);

    if (
      !noModifiers ||
      focusState.isFocusDisabled ||
      !!focusState.editItemKey ||
      e.defaultPrevented
    ) {
      return;
    }

    const target =
      e.target instanceof Element ? e.target : document.activeElement;
    if (target && isInputElement(target)) return;

    if (e.code === "KeyZ") {
      e.preventDefault();
      setStashOpen(false);
      setItemDetailsOpen(false);
      setProjectsViewHidden(true);
    }
  });

  const spaceId = Route.useParams().spaceId;
  const background = useBackground(timelineBackgroundParentId);

  const ProjectLink = useCallback(
    // eslint-disable-next-line react-x/no-nested-component-definitions
    ({
      children,
      projectId,
      className,
      ref,
    }: {
      children?: React.ReactNode;
      projectId: string;
      className?: string;
      ref?: React.Ref<HTMLAnchorElement>;
    }) => {
      return (
        <Link
          to="/spaces/$spaceId/timeline/$date"
          params={{
            date: format(selectedDate, "yyyy-MM-dd"),
            spaceId,
          }}
          search={(previous) => ({ ...previous, projectId })}
          className={className}
          ref={ref}
        >
          {children}
        </Link>
      );
    },
    [selectedDate, spaceId],
  );

  return (
    <div
      {...backdropProps(background)}
      className="relative isolate flex h-full w-full"
    >
      <SurfaceBackground current={background} />
      <ProjectsSplit
        topClassName="overflow-hidden pt-10 max-sm:pt-24"
        projectLink={ProjectLink}
        selectedProjectId={selectedProjectId}
        timelineDays={visibleDays}
      >
        {/* A new date in the URL starts a fresh timeline around it. */}
        <DaysTimeline
          key={startDate.getTime()}
          startDate={startDate}
          scrollDate={scrollDate}
          onScrollDateChange={onScrollDateChange}
          onVisibleDaysChange={handleVisibleDaysChange}
          onTaskAdd={handleAddTask}
          background={background}
        />
      </ProjectsSplit>

      {/* Phones open details full screen instead. */}
      <div className="absolute inset-y-0 right-0 hidden sm:block">
        <ItemDetails />
      </div>
    </div>
  );
};
