import {
  Suspense,
  useCallback,
  useDeferredValue,
  useRef,
  useState,
} from "react";
import type { ReplaceItem } from "@/components/Task/useNoteConversion.ts";
import { Maximize2, PanelTop } from "lucide-react";
import { itemPageLocation } from "@/components/ItemPage/useOpenItemPage.ts";
import { Link } from "@tanstack/react-router";
import { ItemPeek } from "@/components/ItemPage/ItemPopup.tsx";
import { useItemPeek } from "@/components/ItemPage/useItemPeek.ts";
import { Route as SpaceRoute } from "@/routes/spaces.$spaceId.tsx";
import { useItemDetailsEditing } from "./useItemDetailsEditing.ts";
import { MindmapsRowItemIdProvider } from "@/components/Mindmap/ItemMindmapsRow.tsx";
import { useItemReplacement } from "./useItemReplacement.ts";
import { cn } from "@/lib/utils";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import { useFocusStore, parseColumnKey } from "@/store/focusSlice.ts";
import {
  dailyEntryType,
  isTask,
  isTaskTemplate,
  isNote,
  type Item,
  itemByListItemId,
  type ListItemType,
  mindmapNodeOrRootById,
  mindmapNodeType,
  stashEntryType,
  taskTemplateType,
  noteType,
  taskType,
} from "@will-be-done/slices/space";
import { useGlobalListener } from "@/components/GlobalListener/hooks.tsx";
import { TaskBody } from "./TaskBody.tsx";
import { TemplateBody } from "./TemplateBody.tsx";
import { NoteBody } from "./NoteBody.tsx";
import { TopicBody } from "./TopicBody.tsx";
import { mindmapTopicIdOfKey } from "@/components/Mindmap/focusKeys.ts";
import { ResizableDivider } from "@/components/DaysBoard/ResizableDivider.tsx";
import { isInputElement } from "@/utils/isInputElement.ts";
import { ScrollArea } from "@/components/ui/scroll-area";
import { AttachmentDropZone } from "@/components/Attachments/AttachmentDropZone.tsx";
import {
  useItemDetailsSize,
  useItemDetailsOpen,
} from "@/components/ItemDetails/ItemDetailsStore.ts";

const isListItemType = (type: string): type is ListItemType =>
  type === taskType ||
  type === taskTemplateType ||
  type === noteType ||
  type === dailyEntryType ||
  type === stashEntryType;

// ─── Main sidebar panel ──────────────────────────────────────────────────────

// Matches the panel's inset-2, where the resize handle sits.
const panelInset = 8;

export function ItemDetails() {
  const rootRef = useRef<HTMLDivElement>(null);
  const [isResizing, setIsResizing] = useState(false);
  // The panel keeps showing the previous item until the next one's details
  // stop suspending, instead of filling in as each part loads.
  const focusKey = useDeferredValue(useFocusStore((s) => s.focusItemKey));
  const parsed = focusKey ? parseColumnKey(focusKey) : null;
  const focusedListItemType =
    parsed && isListItemType(parsed.type) ? parsed.type : null;
  const focusedListItemId = focusedListItemType && parsed ? parsed.id : null;
  const { data: selectedItem } = useAsyncSelector({
    selector: itemByListItemId,
    args: {
      id: focusedListItemId ?? "",
      modelType: focusedListItemType ?? taskType,
    },
    placeholderData: (previous) => previous,
  });
  const { item, replaceItem } = useItemReplacement(selectedItem);
  const focusedItem = focusedListItemId ? item : undefined;
  // A mindmap topic, the central one included, shows its title and files.
  const focusedTopicId = focusKey ? mindmapTopicIdOfKey(focusKey) : undefined;
  const { data: selectedTopic } = useAsyncSelector({
    selector: mindmapNodeOrRootById,
    args: { id: focusedTopicId ?? "" },
    enabled: !!focusedTopicId,
    placeholderData: (previous) => previous,
  });
  // Another device may have turned the focused topic into a task or note.
  const focusedTopic =
    focusedTopicId && !selectedTopic?.taskId && !selectedTopic?.noteId
      ? selectedTopic
      : undefined;
  const itemId = focusedItem?.id ?? focusedTopic?.id ?? null;
  const isVisible = itemId !== null;

  const { spaceId } = SpaceRoute.useParams();
  const { open: openPeek } = useItemPeek();
  const width = useItemDetailsSize((s) => s.width);
  const setWidth = useItemDetailsSize((s) => s.setWidth);
  const { isOpen: isPanelOpen, toggle } = useItemDetailsOpen();
  const {
    isEditingTitle,
    setIsEditingTitle,
    isEditingDescription,
    setIsEditingDescription,
    isEditingAnyField,
  } = useItemDetailsEditing(itemId);

  // Escape closes panel (not while editing title, or closing a dialog)
  useGlobalListener("keydown", (e: KeyboardEvent) => {
    if (
      e.key === "Escape" &&
      !e.defaultPrevented &&
      isVisible &&
      !isEditingAnyField &&
      !useFocusStore.getState().isFocusDisabled
    ) {
      useFocusStore.getState().resetFocus();
      return;
    }

    const noModifiers = !(e.shiftKey || e.ctrlKey || e.metaKey || e.altKey);

    if (
      e.code === "KeyV" &&
      noModifiers &&
      !useFocusStore.getState().isFocusDisabled &&
      !isEditingAnyField &&
      !e.defaultPrevented
    ) {
      const target =
        e.target instanceof Element ? e.target : document.activeElement;
      if (target && isInputElement(target)) return;

      e.preventDefault();
      toggle();
    }
  });

  const handleResize = useCallback(
    (clientX: number) => {
      const rootRight =
        rootRef.current?.getBoundingClientRect().right ?? window.innerWidth;
      setWidth(rootRight - clientX + panelInset);
    },
    [setWidth],
  );

  const panelWidth = isPanelOpen ? width : 0;
  const widthTransitionClass = isResizing
    ? "transition-none"
    : "transition-[width] duration-300 ease-out";
  const buttonTransitionClass = isResizing
    ? "transition-colors"
    : "transition-[right,colors] duration-300 ease-out";

  const [mindmapsRowItemId, setMindmapsRowItemId] = useState<string | null>(
    null,
  );
  const loadMindmapsRow = () => setMindmapsRowItemId(focusedItem?.id ?? null);

  return (
    <div
      ref={rootRef}
      data-item-details
      onPointerMove={loadMindmapsRow}
      onFocusCapture={loadMindmapsRow}
      className={cn(
        "relative h-full flex-shrink-0 z-1000",
        widthTransitionClass,
      )}
      style={{
        width: `${panelWidth}px`,
      }}
    >
      {/* Toggle button */}
      <button
        type="button"
        aria-label={isPanelOpen ? "Hide item details" : "Show item details"}
        onClick={toggle}
        className={cn(
          "absolute top-1/2 -translate-y-1/2 z-30 w-3 h-6 bg-task-panel border border-task-panel-ring/40 border-r-0 rounded-l-md flex justify-center items-center cursor-pointer hover:brightness-125 focus:outline-none",
          buttonTransitionClass,
        )}
        style={{
          right: `${Math.max(panelWidth - panelInset, 0)}px`,
        }}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width={3}
          height={6}
          fill="none"
          className={cn(
            "text-content-tinted transition-transform duration-300 ease-out",
            {
              "rotate-180": isPanelOpen,
            },
          )}
        >
          <path
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M2.167.5.5 2.737l1.667 2.237"
          />
        </svg>
      </button>

      {/* Panel content */}
      <div
        className={cn("absolute right-0 top-0 h-full", widthTransitionClass)}
        style={{
          width: `${panelWidth}px`,
        }}
      >
        {isPanelOpen && (
          <ResizableDivider
            orientation="vertical"
            onResizePosition={handleResize}
            onResizeStart={() => setIsResizing(true)}
            onResizeEnd={() => setIsResizing(false)}
            className="left-2 inset-y-2 after:inset-y-3 after:bg-transparent"
          />
        )}
        <div
          className={cn(
            "absolute inset-2 overflow-hidden rounded-xl bg-task-panel/95 backdrop-blur-sm safari:bg-task-panel safari:backdrop-blur-none",
            isPanelOpen && "ring-1 ring-task-panel-ring/20",
          )}
        >
          <div
            aria-hidden={!isPanelOpen}
            data-testid="item-details-panel"
            className={cn(
              "h-full transition-[transform,opacity] duration-300 ease-out",
              isPanelOpen
                ? "translate-x-0 opacity-100"
                : "translate-x-6 opacity-0 pointer-events-none",
            )}
            style={{ width: `${width - 2 * panelInset}px` }}
          >
            <AttachmentDropZone
              parent={
                focusedItem
                  ? { parentType: focusedItem.type, parentId: focusedItem.id }
                  : focusedTopic
                    ? { parentType: mindmapNodeType, parentId: focusedTopic.id }
                    : undefined
              }
              className="h-full"
            >
              <ScrollArea rootClassName="h-full">
                {/* Header */}
                <div className="flex items-center gap-2 px-3 py-2 border-b border-task-panel-divider">
                  <span className="text-content-tinted text-xs font-medium flex-1">
                    Item Details
                  </span>
                  {focusedItem && (
                    <button
                      type="button"
                      title="Open in popup"
                      aria-label="Open in popup"
                      onClick={() => openPeek(focusedItem.id)}
                      className="-my-1 cursor-pointer rounded p-1 text-content-tinted transition-colors hover:bg-task-panel-hover hover:text-content"
                    >
                      <PanelTop className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {focusedItem && (
                    <Link
                      {...itemPageLocation(spaceId, focusedItem)}
                      title="Open as page"
                      aria-label="Open as page"
                      className="-my-1 cursor-pointer rounded p-1 text-content-tinted transition-colors hover:bg-task-panel-hover hover:text-content"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                    </Link>
                  )}
                </div>

                <Suspense fallback={null}>
                  {focusedItem ? (
                    <MindmapsRowItemIdProvider value={mindmapsRowItemId}>
                      <ItemDetailsBody
                        item={focusedItem}
                        isEditingTitle={isEditingTitle}
                        setIsEditingTitle={setIsEditingTitle}
                        isEditingDescription={isEditingDescription}
                        setIsEditingDescription={setIsEditingDescription}
                        replaceItem={replaceItem}
                      />
                    </MindmapsRowItemIdProvider>
                  ) : focusedTopic ? (
                    <TopicBody
                      node={focusedTopic}
                      isEditingTitle={isEditingTitle}
                      setIsEditingTitle={setIsEditingTitle}
                      isEditingDescription={isEditingDescription}
                      setIsEditingDescription={setIsEditingDescription}
                    />
                  ) : (
                    <div className="flex items-center justify-center h-32 text-content-tinted/50 text-sm">
                      Select a task
                    </div>
                  )}
                </Suspense>
              </ScrollArea>
            </AttachmentDropZone>
          </div>
        </div>
      </div>
      <ItemPeek />
    </div>
  );
}

// ─── Body dispatcher ──────────────────────────────────────────────────────────

export function ItemDetailsBody({
  item,
  isEditingTitle,
  setIsEditingTitle,
  isEditingDescription,
  setIsEditingDescription,
  replaceItem,
}: {
  item: Item;
  isEditingTitle: boolean;
  setIsEditingTitle: (v: boolean) => void;
  isEditingDescription: boolean;
  setIsEditingDescription: (v: boolean) => void;
  replaceItem?: ReplaceItem;
}) {
  if (isTask(item)) {
    return (
      <TaskBody
        task={item}
        isEditingTitle={isEditingTitle}
        setIsEditingTitle={setIsEditingTitle}
        isEditingDescription={isEditingDescription}
        setIsEditingDescription={setIsEditingDescription}
        replaceItem={replaceItem}
      />
    );
  }

  if (isTaskTemplate(item)) {
    return (
      <TemplateBody
        template={item}
        isEditingTitle={isEditingTitle}
        setIsEditingTitle={setIsEditingTitle}
        isEditingDescription={isEditingDescription}
        setIsEditingDescription={setIsEditingDescription}
        replaceItem={replaceItem}
      />
    );
  }

  if (isNote(item)) {
    return (
      <NoteBody
        note={item}
        isEditingTitle={isEditingTitle}
        setIsEditingTitle={setIsEditingTitle}
        isEditingDescription={isEditingDescription}
        setIsEditingDescription={setIsEditingDescription}
        replaceItem={replaceItem}
      />
    );
  }

  return null;
}
