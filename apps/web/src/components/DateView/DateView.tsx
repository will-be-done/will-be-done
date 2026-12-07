import { useEffect, useCallback, useMemo, useRef, useState } from "react";
import { addDays, format, startOfDay, subDays } from "date-fns";
import { useAsyncDispatch, useSelectAsync } from "@will-be-done/hyperdb/react";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import {
  createTaskInList,
  type DailyList,
  dailyListsByDates,
  dailyEntryChildrenForDisplay,
  dailyEntryByTaskId,
  doneDailyEntryChildrenForDisplay,
  dailyEntryType,
  inboxProjectId,
  parseDMY,
  type TaskTemplateOccurrence,
  timelineBackgroundParentId,
} from "@will-be-done/slices/space";

import { cn } from "@/lib/utils.ts";
import {
  buildFocusKey,
  focusTaskTitleTextareaByKey,
  prepareTextInputFocus,
  useFocusStore,
} from "@/store/focusSlice.ts";
import { PreloadedTaskComp } from "@/components/Task/Task.tsx";
import { ProjectedTaskCard } from "@/components/Task/ProjectedTaskCard.tsx";
import { useUpcomingOccurrences } from "@/components/Task/useUpcomingOccurrences.ts";
import { useCurrentDMY } from "@/components/DaysBoard/hooks.tsx";
import { Link, useNavigate } from "@tanstack/react-router";
import { Route } from "@/routes/spaces.$spaceId.tsx";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover.tsx";
import { Calendar } from "@/components/ui/calendar.tsx";
import {
  type DndModelData,
  isModelDNDData,
  canDropModelData,
  isActiveDropTarget,
} from "@/lib/dnd/models";
import invariant from "tiny-invariant";
import {
  dropTargetForElements,
  type ElementDropTargetEventBasePayload,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { autoScrollForElements } from "@atlaskit/pragmatic-drag-and-drop-auto-scroll/element";
import { Stash } from "@/components/Stash/Stash.tsx";
import { useStashDesktopOffset } from "@/components/Stash/useStashDesktopOffset.ts";
import { captureWebAnalytics } from "@/lib/analytics";
import { DayEventsStrip } from "@/components/ExternalEvents/ExternalEventChip.tsx";
import { useDayExternalEvents } from "@/components/ExternalEvents/useExternalEvents.ts";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  BackgroundButton,
  pillClass,
  SurfaceBackground,
} from "@/components/Background/Background.tsx";
import {
  backdropProps,
  useBackground,
} from "@/components/Background/useBackground.ts";

const ChevronLeft = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    fill="none"
    width="5"
    height="8"
    viewBox="0 0 5 8"
  >
    <path
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.5"
      d="M4 7 1 4l3-3"
    />
  </svg>
);

const ChevronRight = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    fill="none"
    width="5"
    height="8"
    viewBox="0 0 5 8"
  >
    <path
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.5"
      d="M1 1l3 3-3 3"
    />
  </svg>
);

const SingleDayColumn = ({
  dailyList,
  occurrences,
  onTaskAdd,
  previousDate,
  nextDate,
}: {
  dailyList: DailyList;
  occurrences: TaskTemplateOccurrence[];
  onTaskAdd: (dailyList: DailyList) => void;
  previousDate: Date;
  nextDate: Date;
}) => {
  const spaceId = Route.useParams().spaceId;
  const navigate = useNavigate();
  const [calendarOpen, setCalendarOpen] = useState(false);
  const currentDate = useCurrentDMY();
  const isToday = currentDate === dailyList.date;

  const { data: itemsForDisplay = [] } = useAsyncSelector({
    selector: dailyEntryChildrenForDisplay,
    args: { dailyListId: dailyList.id },
  });

  const { data: doneItemsForDisplay = [] } = useAsyncSelector({
    selector: doneDailyEntryChildrenForDisplay,
    args: { dailyListId: dailyList.id },
  });
  const externalEvents = useDayExternalEvents(dailyList.date);

  const columnRef = useRef<HTMLDivElement>(null);
  const [isOver, setIsOver] = useState(false);

  useEffect(() => {
    if (!dailyList) return;
    invariant(columnRef.current);
    const updateDropIndicator = (args: ElementDropTargetEventBasePayload) =>
      setIsOver(isActiveDropTarget(args));

    return dropTargetForElements({
      element: columnRef.current,
      getData: (): DndModelData => ({
        modelId: dailyList.id,
        modelType: dailyList.type,
      }),
      canDrop: ({ source }) =>
        canDropModelData(source.data, {
          modelId: dailyList.id,
          modelType: dailyList.type,
        }),
      getIsSticky: () => true,
      onDragEnter: updateDropIndicator,
      onDrag: updateDropIndicator,
      onDropTargetChange: updateDropIndicator,
      onDragLeave: () => setIsOver(false),
      onDragStart: updateDropIndicator,
      onDrop: () => setIsOver(false),
    });
  }, [dailyList]);

  return (
    <div
      ref={columnRef}
      data-focus-column
      data-drop-active={isOver || undefined}
      data-column-model-id={dailyList.id}
      data-column-model-type={dailyList.type}
      className={cn(
        "mt-6 flex w-full flex-col rounded-xl bg-column-panel p-3 shadow-lg sm:mt-[calc(1.5rem+var(--tabs-inset,0px))]",
        isOver && "ring-2 ring-inset ring-accent",
      )}
    >
      {/* Date header with navigation arrows */}
      <div className="flex items-center justify-between mb-5">
        <Link
          to="/spaces/$spaceId/dates/$date"
          params={{
            date: format(previousDate, "yyyy-MM-dd"),
            spaceId,
          }}
          className="w-8 h-8 flex items-center justify-center rounded-md text-content-tinted hover:text-primary hover:bg-surface-elevated transition-colors"
          aria-label="Previous day"
        >
          <ChevronLeft />
        </Link>

        <Popover open={calendarOpen} onOpenChange={setCalendarOpen}>
          <PopoverTrigger asChild>
            <div className="flex items-baseline gap-2.5 cursor-pointer transition-opacity select-none">
              <span className="text-xs text-subheader">
                {format(parseDMY(dailyList.date), "dd MMM")}
              </span>
              <span
                className={cn("uppercase text-content text-3xl font-bold", {
                  "text-accent": isToday,
                })}
              >
                {format(parseDMY(dailyList.date), "EEEE")}
              </span>
            </div>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="center">
            <Calendar
              mode="single"
              selected={parseDMY(dailyList.date)}
              onSelect={(date) => {
                if (date) {
                  void navigate({
                    to: "/spaces/$spaceId/dates/$date",
                    params: {
                      spaceId,
                      date: format(date, "yyyy-MM-dd"),
                    },
                  });
                  setCalendarOpen(false);
                }
              }}
            />
          </PopoverContent>
        </Popover>

        <Link
          to="/spaces/$spaceId/dates/$date"
          params={{
            date: format(nextDate, "yyyy-MM-dd"),
            spaceId,
          }}
          className="w-8 h-8 flex items-center justify-center rounded-md text-content-tinted hover:text-primary hover:bg-surface-elevated transition-colors"
          aria-label="Next day"
        >
          <ChevronRight />
        </Link>
      </div>

      {/* Add task row at the top of the list */}
      <button
        type="button"
        onClick={() => onTaskAdd(dailyList)}
        className="w-full flex items-center justify-center gap-2 text-sm text-content-tinted/60 hover:text-content-tinted py-1.5 mb-3 transition-colors group cursor-pointer"
      >
        <span className="w-4 h-4 rounded-full border border-current flex items-center justify-center flex-shrink-0 opacity-60 group-hover:opacity-100 transition-opacity">
          <svg
            width="8"
            height="8"
            viewBox="0 0 8 8"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path
              d="M4 1v6M1 4h6"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </span>
        <span>Add task</span>
      </button>

      <div className="flex flex-col gap-4 w-full p-1">
        <DayEventsStrip events={externalEvents} />

        {occurrences.map((occurrence) => (
          <ProjectedTaskCard
            key={occurrence.id}
            occurrence={occurrence}
            onAddTask={() => onTaskAdd(dailyList)}
          />
        ))}

        {itemsForDisplay.map((displayData) => (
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
            centerScheduleDate
          />
        ))}

        {doneItemsForDisplay.map((displayData) => (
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
            centerScheduleDate
          />
        ))}

        {/* {taskIds.length === 0 && doneTaskIds.length === 0 && ( */}
        {/*   <div className="text-content-tinted text-sm text-center py-8"> */}
        {/*     No tasks for this day */}
        {/*   </div> */}
        {/* )} */}
      </div>
    </div>
  );
};

export const DateView = ({ selectedDate }: { selectedDate: Date }) => {
  const startingDate = useMemo(() => startOfDay(selectedDate), [selectedDate]);
  const previousDate = useMemo(() => subDays(selectedDate, 1), [selectedDate]);
  const nextDate = useMemo(() => addDays(selectedDate, 1), [selectedDate]);
  const scrollRestorationId = useMemo(
    () => `date-view-scroll-${format(startingDate, "yyyy-MM-dd")}`,
    [startingDate],
  );

  const { data: dailyLists = [] } = useAsyncSelector({
    selector: dailyListsByDates,
    args: { dates: [startingDate.getTime()] },
  });
  const days = useMemo(() => [startingDate], [startingDate]);
  const occurrencesOf = useUpcomingOccurrences(days);
  const dispatch = useAsyncDispatch();
  const select = useSelectAsync();
  const { data: inboxId = "" } = useAsyncSelector({
    selector: inboxProjectId,
    args: {},
  });
  const stashOffset = useStashDesktopOffset();
  // The day shares the timeline's background.
  const background = useBackground(timelineBackgroundParentId);

  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    invariant(scrollRef.current);
    return autoScrollForElements({
      element: scrollRef.current,
      canScroll: ({ source }) => isModelDNDData(source.data),
    });
  }, []);

  const handleAddTask = useCallback(
    (dailyList: DailyList) => {
      prepareTextInputFocus();

      void (async () => {
        const task = await dispatch(
          createTaskInList({
            dailyListId: dailyList.id,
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

        const focusKey = buildFocusKey(entry.id, dailyEntryType);
        useFocusStore.getState().editByKey(focusKey);

        if (focusTaskTitleTextareaByKey(focusKey)) return;

        window.requestAnimationFrame(() => {
          focusTaskTitleTextareaByKey(focusKey);
        });
      })();
    },
    [dispatch, inboxId, select],
  );

  return (
    <div
      {...backdropProps(background)}
      className="relative isolate h-full min-w-0 overflow-hidden"
    >
      <SurfaceBackground current={background} coverWindow />
      <Stash belowViewTabs />
      <div
        className={cn(
          "absolute right-[calc(0.5rem+var(--details-inset,0px))] top-2 z-10 flex items-center [app-region:no-drag]",
          pillClass,
        )}
      >
        <BackgroundButton
          parentId={timelineBackgroundParentId}
          current={background}
        />
      </div>
      <ScrollArea
        ref={scrollRef}
        data-scroll-restoration-id={scrollRestorationId}
        rootClassName="h-full min-w-0"
        style={{
          paddingLeft: stashOffset ? `${stashOffset}px` : undefined,
          paddingRight: "var(--details-inset, 0px)",
          transition: "padding-left 200ms ease-out",
        }}
      >
        <div className="max-w-lg mx-auto px-4 py-4">
          {dailyLists[0] && (
            <SingleDayColumn
              dailyList={dailyLists[0]}
              occurrences={occurrencesOf(dailyLists[0].date)}
              onTaskAdd={handleAddTask}
              previousDate={previousDate}
              nextDate={nextDate}
            />
          )}
        </div>
      </ScrollArea>
    </div>
  );
};
