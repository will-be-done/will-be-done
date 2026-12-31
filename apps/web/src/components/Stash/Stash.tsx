import { useCallback, useEffect, useRef, useState } from "react";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import {
  dropTargetForElements,
  type ElementDropTargetEventBasePayload,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { useAsyncDispatch, useSelectAsync } from "@will-be-done/hyperdb/react";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import {
  ItemForDisplay,
  createTaskInStash,
  doneStashEntryChildrenForDisplay,
  inboxProjectId,
  STASH_ID,
  stashEntryChildrenForDisplay,
  stashEntryByTaskId,
  stashEntryType,
  stashType,
} from "@will-be-done/slices/space";
import { PreloadedTaskComp } from "@/components/Task/Task.tsx";
import { TasksColumn } from "@/components/TasksGrid/TasksGrid.tsx";
import { useGlobalListener } from "@/components/GlobalListener/hooks.tsx";
import {
  type DndModelData,
  canDropModelData,
  isActiveDropTarget,
} from "@/lib/dnd/models";
import { cn } from "@/lib/utils.ts";
import { useIsMobile } from "@/hooks/use-mobile.ts";
import { isInputElement } from "@/utils/isInputElement.ts";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  buildFocusKey,
  prepareTextInputFocus,
  useFocusStore,
} from "@/store/focusSlice.ts";
import { ResizableDivider } from "../DaysBoard/ResizableDivider.tsx";
import {
  STASH_BUTTON_WIDTH,
  useStashOpen,
  useStashSize,
} from "../DaysBoard/StashStore.ts";
import { captureWebAnalytics } from "@/lib/analytics";

const StashColumnView = ({
  onTaskAdd,
  itemsForDisplay,
}: {
  onTaskAdd: () => void;
  itemsForDisplay: ItemForDisplay[];
}) => {
  const { data: doneItemsForDisplay = [] } = useAsyncSelector({
    selector: doneStashEntryChildrenForDisplay,
    args: {},
  });

  return (
    <TasksColumn
      isHidden={false}
      onHideClick={() => {}}
      header={null}
      columnModelId={STASH_ID}
      columnModelType={stashType}
      panelWidth={200}
      onAddClick={onTaskAdd}
    >
      <div className="flex flex-col gap-2 w-full pt-0.5 pb-4 min-h-full">
        <button
          type="button"
          onClick={onTaskAdd}
          className="w-full flex items-center justify-center gap-2 text-sm text-content-tinted/60 hover:text-content-tinted py-1.5 transition-colors group/stash-add cursor-pointer"
        >
          <span className="w-4 h-4 rounded-full border border-current flex items-center justify-center flex-shrink-0 opacity-60 group-hover/stash-add:opacity-100 transition-opacity">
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
          />
        ))}
      </div>
    </TasksColumn>
  );
};

const useAddStashTask = () => {
  const dispatch = useAsyncDispatch();
  const select = useSelectAsync();

  return useCallback(() => {
    prepareTextInputFocus();

    void (async () => {
      const inboxId = await select({ selector: inboxProjectId, args: {} });
      const task = await dispatch(
        createTaskInStash({
          projectId: inboxId,
          position: "prepend",
          sectionPosition: "prepend",
        }),
      );
      captureWebAnalytics({
        name: "task_created",
        properties: { creation_method: "add_button", location: "stash" },
      });

      const entry = await select({
        selector: stashEntryByTaskId,
        args: { taskId: task.id },
      });
      if (!entry) return;

      const focusKey = buildFocusKey(entry.id, stashEntryType);
      useFocusStore.getState().editByKey(focusKey);
    })();
  }, [dispatch, select]);
};

// Phones have no room for the side panel, so Today shows the stash as a
// plain section under the day's tasks.
export const StashSection = () => {
  const { data: itemsForDisplay = [] } = useAsyncSelector({
    selector: stashEntryChildrenForDisplay,
    args: {},
  });
  const handleAddTask = useAddStashTask();

  return (
    <section
      data-testid="stash-section"
      className="mt-4 rounded-xl bg-surface/95 px-2 pt-3 ring-1 ring-inset ring-ring"
    >
      <h2 className="mb-2 text-center text-xl font-bold uppercase text-content select-none">
        Stash
      </h2>
      <StashColumnView
        onTaskAdd={handleAddTask}
        itemsForDisplay={itemsForDisplay}
      />
    </section>
  );
};

// belowViewTabs starts the open panel under the floating view tabs, level
// with the sidebar, on pages that reach the window's top.
export const Stash = ({
  belowViewTabs = false,
}: {
  belowViewTabs?: boolean;
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { data: itemsForDisplay = [] } = useAsyncSelector({
    selector: stashEntryChildrenForDisplay,
    args: {},
  });
  const stashTaskCount = itemsForDisplay.length;
  const { isOpen, toggle } = useStashOpen();
  const isMobile = useIsMobile();
  const width = useStashSize((s) => s.width);
  const setWidth = useStashSize((s) => s.setWidth);
  const [isTaskOverButton, setIsTaskOverButton] = useState(false);
  const [isResizing, setIsResizing] = useState(false);

  useEffect(() => {
    if (isOpen) return;

    const focusState = useFocusStore.getState();
    const focusedItem = focusState.focusItemKey
      ? rootRef.current?.querySelector(
          `[data-focusable-key="${focusState.focusItemKey}"]`,
        )
      : null;
    if (!focusedItem) return;

    focusState.resetFocus();
    buttonRef.current?.focus({ preventScroll: true });
  }, [isOpen]);

  useGlobalListener("keydown", (e: KeyboardEvent) => {
    const focusState = useFocusStore.getState();
    const noModifiers = !(e.shiftKey || e.ctrlKey || e.metaKey || e.altKey);

    if (
      e.code !== "Backslash" ||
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

    e.preventDefault();
    toggle();
  });

  useEffect(() => {
    const element = buttonRef.current;
    if (!element) return;

    const updateDropIndicator = (args: ElementDropTargetEventBasePayload) =>
      setIsTaskOverButton(isActiveDropTarget(args));

    return combine(
      dropTargetForElements({
        element,
        getData: (): DndModelData => ({
          modelId: STASH_ID,
          modelType: stashType,
        }),
        canDrop: ({ source }) =>
          canDropModelData(source.data, {
            modelId: STASH_ID,
            modelType: stashType,
          }),
        getIsSticky: () => true,
        onDragEnter: updateDropIndicator,
        onDrag: updateDropIndicator,
        onDropTargetChange: updateDropIndicator,
        onDragLeave: () => setIsTaskOverButton(false),
        onDragStart: updateDropIndicator,
        onDrop: () => setIsTaskOverButton(false),
      }),
    );
  }, []);

  const handleAddTask = useAddStashTask();

  const handleResize = useCallback(
    (clientX: number) => {
      const rootLeft = rootRef.current?.getBoundingClientRect().left ?? 0;
      setWidth(clientX - rootLeft);
    },
    [setWidth],
  );

  const panelWidth = isOpen ? width : 0;
  const rootWidth = isOpen ? panelWidth : STASH_BUTTON_WIDTH;
  const widthTransitionClass = isResizing
    ? "transition-none"
    : "transition-[width] duration-300 ease-out";

  const stashButton = (
    <button
      ref={buttonRef}
      type="button"
      aria-expanded={isOpen}
      aria-label="Toggle stash"
      data-testid="stash-toggle"
      onClick={toggle}
      className={cn(
        "pointer-events-auto relative flex w-full flex-col items-center justify-center px-0 py-3",
        "cursor-pointer rounded-r-xl border-r border-ring/30",
        "bg-panel-tinted/80 backdrop-blur-sm transition-colors safari:bg-panel-tinted-opaque safari:backdrop-blur-none",
        "hover:bg-panel-tinted focus:outline-none",
        isTaskOverButton &&
          !isOpen &&
          "bg-accent/10 ring-2 ring-accent ring-inset",
      )}
    >
      {stashTaskCount > 0 && (
        <span
          data-testid="stash-count"
          className="mb-2.5 flex min-w-5 items-center justify-center rounded-full bg-content-tinted/10 px-1 text-[11px] font-semibold leading-none tabular-nums text-content-tinted/60 select-none h-5"
        >
          {stashTaskCount}
        </span>
      )}
      <span
        className="text-xs font-bold uppercase tracking-widest text-content-tinted select-none"
        style={{
          writingMode: "vertical-rl",
          textOrientation: "mixed",
          transform: "rotate(180deg)",
        }}
      >
        stash
      </span>
    </button>
  );

  return (
    <div
      ref={rootRef}
      data-testid="stash-root"
      className={cn(
        // Only its parts take the pointer: the timeline scrolls on beneath.
        "pointer-events-none absolute left-0 top-0 z-20 hidden h-full sm:flex",
        widthTransitionClass,
      )}
      style={{ width: `${rootWidth}px` }}
    >
      <div
        className={cn(
          widthTransitionClass,
          "pointer-events-auto h-full overflow-hidden",
        )}
        style={{ width: `${panelWidth}px` }}
      >
        <div
          aria-hidden={!isOpen}
          inert={!isOpen}
          data-testid="stash-panel"
          className={cn(
            "h-full py-2 transition-transform duration-300 ease-out",
            belowViewTabs && "pt-12",
            isOpen ? "translate-x-0" : "-translate-x-6 pointer-events-none",
          )}
          style={{ width: `${width}px` }}
        >
          <div className="h-full overflow-hidden rounded-r-xl bg-surface/95 ring-1 ring-inset ring-ring backdrop-blur-sm safari:bg-surface safari:backdrop-blur-none">
            <ScrollArea rootClassName="h-full">
              {!isMobile && (
                <StashColumnView
                  onTaskAdd={handleAddTask}
                  itemsForDisplay={itemsForDisplay}
                />
              )}
            </ScrollArea>
          </div>
        </div>
      </div>

      {isOpen && (
        <ResizableDivider
          orientation="vertical"
          onResizePosition={handleResize}
          onResizeStart={() => setIsResizing(true)}
          onResizeEnd={() => setIsResizing(false)}
          className="pointer-events-auto left-full top-0"
        />
      )}

      <div
        className={cn(
          "flex flex-shrink-0 items-center justify-center",
          isOpen
            ? "absolute top-1/2 z-30 -translate-y-1/2"
            : "relative -ml-px h-full border-l border-ring/30",
        )}
        style={{
          width: `${STASH_BUTTON_WIDTH}px`,
          left: isOpen ? `${panelWidth}px` : undefined,
        }}
      >
        {stashButton}
      </div>
    </div>
  );
};
