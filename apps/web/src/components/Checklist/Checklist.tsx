import { burstFrom } from "@/lib/confetti";
import { useCanEditSpace } from "@/components/spaceRoleContext";
import {
  claimCompletionBurst,
  forgetCompletion,
  useTaskDoneFeedback,
  wasJustCompleted,
} from "@/lib/taskDoneFeedback";
import {
  type ComponentProps,
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import invariant from "tiny-invariant";
import { Checkbox } from "@base-ui-components/react/checkbox";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import {
  draggable,
  dropTargetForElements,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import {
  attachClosestEdge,
  type Edge,
} from "@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge";
import clsx from "clsx";
import { GripVertical, Plus, X } from "lucide-react";
import { useAsyncDispatch } from "@will-be-done/hyperdb/react";
import { useAsyncSelector, useSelectAsync } from "@will-be-done/hyperdb/react";
import {
  type ChecklistItem,
  type Task,
  type TaskTemplate,
  getDropModelData,
  checklistItemChildren,
  checklistItemSiblings,
  checklistItemType,
  createItem as createChecklistItem,
  createItemAfter,
  deleteItems,
  toggleChecklistItemState,
  updateChecklistItemContent,
} from "@will-be-done/slices/space";
import {
  type DndModelData,
  canDropModelData,
  getDropIndicatorEdge,
} from "@/lib/dnd/models";
import { setElementDragPreview } from "@/lib/dnd/dragPreview";
import { cn } from "@/lib/utils";
import { buildFocusKey, useFocusStore } from "@/store/focusSlice";
import { useUndoToast } from "@/store/undo";
import { focusChecklistItem } from "./focus";
import { captureWebAnalytics } from "@/lib/analytics";
import {
  RichTextEditor,
  type RichTextEditorHandle,
  type RichTextExitKey,
} from "@/components/RichText/LazyRichTextEditor";
import { RichTextView } from "@/components/RichText/RichTextView";
import { viewTextOffset } from "@/components/RichText/caret";
import { useSavedRichText } from "@/components/RichText/useSavedRichText";

// Long enough for the pop and most of the burst before the row moves away.
const COMMIT_DELAY_MS = 500;

export function CheckboxComp({
  checked: committed,
  onChange,
  taskId,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  // Lets a row remounted by its completion still pop, and makes a click play
  // the completion before the task moves.
  taskId?: string;
}) {
  const taskDoneFeedback = useTaskDoneFeedback();
  const canEdit = useCanEditSpace();
  const [pending, setPending] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const checked = committed || pending;
  const committedRef = useRef(committed);
  useEffect(() => {
    committedRef.current = committed;
  }, [committed]);

  // Pop only when it becomes checked, not for rows that were already done.
  const [wasChecked, setWasChecked] = useState(checked);
  const [animate, setAnimate] = useState(
    () => checked && taskId !== undefined && wasJustCompleted(taskId),
  );
  if (checked !== wasChecked) {
    setWasChecked(checked);
    if (checked) setAnimate(true);
  }

  const rootRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!checked || !taskId || !rootRef.current) return;
    if (claimCompletionBurst(taskId)) burstFrom(rootRef.current);
  }, [checked, taskId]);

  const handleChange = (next: boolean) => {
    if (!taskId) return onChange(next);
    if (pending) {
      clearTimeout(timerRef.current);
      setPending(false);
      return;
    }
    if (!next) return onChange(next);

    taskDoneFeedback([taskId]);
    if (!canEdit || matchMedia("(prefers-reduced-motion: reduce)").matches)
      return onChange(next);
    setPending(true);
    // Not cleared on unmount: the completion must land even if the row goes.
    timerRef.current = setTimeout(() => {
      // The pop has played; a row remounted by the move should not replay it.
      forgetCompletion(taskId);
      // onChange toggles, so skip it if a shortcut completed the task meanwhile.
      if (!committedRef.current) onChange(true);
      setPending(false);
    }, COMMIT_DELAY_MS);
  };

  return (
    <Checkbox.Root
      ref={rootRef}
      defaultChecked
      className={clsx(
        "flex size-4 items-center justify-center rounded-sm bg-input-bg ring-1 ring-ring mt-0.5 transition-all hover:ring-ring-hover data-[checked]:bg-input-checked data-[checked]:ring-input-checked flex-shrink-0 cursor-pointer",
        animate && "data-[checked]:motion-safe:animate-check-pop",
      )}
      tabIndex={-1}
      checked={checked}
      onCheckedChange={handleChange}
    >
      <Checkbox.Indicator
        className={clsx(
          "flex text-white data-[unchecked]:hidden",
          animate && "motion-safe:animate-check-draw",
        )}
      >
        <CheckIcon className="size-2.5" />
      </Checkbox.Indicator>
    </Checkbox.Root>
  );
}

function CheckIcon(props: ComponentProps<"svg">) {
  return (
    <svg
      fill="currentcolor"
      width="10"
      height="10"
      viewBox="0 0 10 10"
      {...props}
    >
      <path d="M9.1603 1.12218C9.50684 1.34873 9.60427 1.81354 9.37792 2.16038L5.13603 8.66012C5.01614 8.8438 4.82192 8.96576 4.60451 8.99384C4.3871 9.02194 4.1683 8.95335 4.00574 8.80615L1.24664 6.30769C0.939709 6.02975 0.916013 5.55541 1.19372 5.24822C1.47142 4.94102 1.94536 4.91731 2.2523 5.19524L4.36085 7.10461L8.12299 1.33999C8.34934 0.993152 8.81376 0.895638 9.1603 1.12218Z" />
    </svg>
  );
}

const DropChecklistIndicator = ({
  direction,
}: {
  direction: "top" | "bottom";
}) => {
  return (
    <div
      data-drop-indicator={direction}
      className={clsx(
        "pointer-events-none absolute left-0 right-0 z-10 h-[2px] bg-accent",
        direction === "top"
          ? "top-0 -translate-y-1/2"
          : "bottom-0 translate-y-1/2",
      )}
    />
  );
};

type ChecklistFocusKey = ReturnType<typeof buildFocusKey>;
type ChecklistEditTrigger = "click" | "doubleClick";

const focusParentFromChecklist = (focusableItemKey?: ChecklistFocusKey) => {
  if (!focusableItemKey) return;

  const focusStore = useFocusStore.getState();

  focusStore.focusByKey(focusableItemKey, true);
  focusStore.resetEdit();
};

const focusParentElementFromChecklist = (
  focusableItemKey?: ChecklistFocusKey,
) => {
  focusParentFromChecklist(focusableItemKey);
  if (!focusableItemKey) return;

  window.requestAnimationFrame(() => {
    document
      .querySelector<HTMLElement>(
        `[data-focusable-key="${CSS.escape(focusableItemKey)}"]`,
      )
      ?.focus();
  });
};

const ChecklistItemComp = ({
  item,
  focusableItemKey,
  editTrigger,
  onItemsRemoved,
}: {
  item: ChecklistItem;
  focusableItemKey?: ChecklistFocusKey;
  editTrigger: ChecklistEditTrigger;
  onItemsRemoved: () => void;
}) => {
  const dispatch = useAsyncDispatch();
  const withUndo = useUndoToast();
  const select = useSelectAsync();
  const rowRef = useRef<HTMLDivElement | null>(null);
  const dragHandleRef = useRef<HTMLButtonElement | null>(null);
  const editorRef = useRef<RichTextEditorHandle | null>(null);
  const [closestEdge, setClosestEdge] = useState<Edge | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [caretOffset, setCaretOffset] = useState<number>();
  const persistContentDoc = useCallback(
    (contentDoc: string) =>
      dispatch(updateChecklistItemContent({ id: item.id, contentDoc })),
    [dispatch, item.id],
  );
  const {
    text: content,
    doc: contentDoc,
    saveDoc,
  } = useSavedRichText(
    item.content,
    item.contentDoc,
    "title",
    persistContentDoc,
  );

  useEffect(() => {
    const rowElement = rowRef.current;
    const dragHandleElement = dragHandleRef.current;
    invariant(rowElement);
    invariant(dragHandleElement);

    return combine(
      draggable({
        element: dragHandleElement,
        getInitialData: (): DndModelData => ({
          modelId: item.id,
          modelType: checklistItemType,
        }),
        onGenerateDragPreview: ({ location, nativeSetDragImage }) => {
          setElementDragPreview({
            source: rowElement,
            input: location.current.input,
            nativeSetDragImage,
          });
        },
      }),
      dropTargetForElements({
        element: rowElement,
        canDrop: ({ source }) =>
          canDropModelData(source.data, {
            modelId: item.id,
            modelType: checklistItemType,
          }),
        getData: ({ input, element }) => {
          const data: DndModelData = {
            modelId: item.id,
            modelType: checklistItemType,
          };

          return attachClosestEdge(data, {
            input,
            element,
            allowedEdges: ["top", "bottom"],
          });
        },
        onDragEnter: (args) => setClosestEdge(getDropIndicatorEdge(args)),
        onDrag: (args) => setClosestEdge(getDropIndicatorEdge(args)),
        onDropTargetChange: (args) =>
          setClosestEdge(getDropIndicatorEdge(args)),
        onDragLeave: () => setClosestEdge(null),
        onDrop: () => setClosestEdge(null),
      }),
    );
  }, [item.id, select]);

  useEffect(() => {
    const rowElement = rowRef.current;
    if (!rowElement) return;

    const handleEditRequest = (event: Event) => {
      event.preventDefault();
      setIsEditing(true);
    };
    rowElement.addEventListener("checklist-item-edit", handleEditRequest);

    return () => {
      rowElement.removeEventListener("checklist-item-edit", handleEditRequest);
    };
  }, []);

  const handleReadonlyItemClick = (event: MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();

    if (editTrigger === "click") {
      setCaretOffset(viewTextOffset(event));
      setIsEditing(true);
    }
  };

  const handleReadonlyItemDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();

    if (editTrigger === "doubleClick") {
      setCaretOffset(viewTextOffset(event));
      setIsEditing(true);
    }
  };

  const focusItemInCurrentChecklist = (itemId: string) => {
    focusChecklistItem(itemId, {
      root: rowRef.current?.closest("[data-checklist-container]"),
    });
  };

  // Backspace in an empty row is editing, so only the delete button offers
  // undo.
  const removeItem = (offerUndo: boolean) => {
    void (async () => {
      const [before, after] = await select({
        selector: checklistItemSiblings,
        args: { itemId: item.id },
      });
      editorRef.current?.flush();
      const remove = () => dispatch(deleteItems({ ids: [item.id] }));
      await (offerUndo ? withUndo(remove) : remove());

      if (before) {
        focusItemInCurrentChecklist(before.id);
      } else if (after) {
        focusItemInCurrentChecklist(after.id);
      } else {
        onItemsRemoved();
      }
    })();
  };

  const handleEditorExit = (key: RichTextExitKey) => {
    setIsEditing(false);

    if (key === "Enter") {
      void (async () => {
        const newItem = await dispatch(createItemAfter({ itemId: item.id }));
        focusItemInCurrentChecklist(newItem.id);
      })();
    } else {
      focusParentElementFromChecklist(focusableItemKey);
    }
  };

  return (
    <div className="relative">
      {closestEdge === "top" && <DropChecklistIndicator direction="top" />}
      <div
        ref={rowRef}
        data-checklist-item-id={item.id}
        className="group/checklist-item flex min-h-7 items-start gap-1.5 px-2 py-1 text-xs text-content"
      >
        <button
          ref={dragHandleRef}
          className="mt-0.5 flex h-3.5 w-3.5 shrink-0 cursor-grab items-center justify-center text-content-tinted opacity-0 transition-opacity hover:opacity-100 active:cursor-grabbing group-hover/checklist-item:opacity-100 focus-visible:opacity-100"
          aria-label="Drag checklist item"
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>
        <CheckboxComp
          checked={item.state === "done"}
          onChange={() => {
            void (async () => {
              await dispatch(toggleChecklistItemState({ id: item.id }));
              if (item.state === "todo") {
                captureWebAnalytics({
                  name: "checklist_item_completed",
                  properties: { parent_type: item.parentType },
                });
              }
            })();
          }}
        />
        {isEditing ? (
          <RichTextEditor
            ref={editorRef}
            kind="title"
            doc={contentDoc}
            text={content}
            onSave={saveDoc}
            onExit={handleEditorExit}
            onFocus={() => {
              setCaretOffset(undefined);
              focusParentFromChecklist(focusableItemKey);
            }}
            onBlur={() => setIsEditing(false)}
            onEmptyBackspace={() => removeItem(false)}
            autoFocus
            caretOffset={caretOffset}
            ariaLabel="Checklist item"
            className={cn(
              "min-h-4 pt-0.5 leading-4 [overflow-wrap:anywhere]",
              item.state === "done" && "text-content-tinted line-through",
            )}
          />
        ) : (
          <div
            data-disable-task-shortcuts
            className={cn(
              "min-h-4 flex-1 cursor-default whitespace-break-spaces rounded-sm pt-0.5 leading-4 [overflow-wrap:anywhere] focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent",
              item.state === "done" && "text-content-tinted line-through",
            )}
            tabIndex={editTrigger === "click" ? 0 : undefined}
            onClick={handleReadonlyItemClick}
            onDoubleClick={handleReadonlyItemDoubleClick}
            onKeyDown={(event) => {
              if (
                editTrigger === "click" &&
                event.target === event.currentTarget &&
                (event.key === "Enter" || event.key === " ")
              ) {
                event.preventDefault();
                event.stopPropagation();
                setIsEditing(true);
              }
            }}
          >
            <RichTextView text={content} />
          </div>
        )}
        <button
          type="button"
          aria-label="Delete checklist item"
          onClick={(event) => {
            event.stopPropagation();
            removeItem(true);
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          className="-my-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-content-tinted opacity-100 transition-[color,opacity] hover:text-content focus-visible:bg-task-panel-hover focus-visible:text-content focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring-hover [@media(hover:hover)_and_(pointer:fine)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)]:group-hover/checklist-item:opacity-100"
        >
          <X className="size-3.5" />
        </button>
      </div>
      {closestEdge === "bottom" && (
        <DropChecklistIndicator direction="bottom" />
      )}
    </div>
  );
};

type ChecklistItemsProps = {
  parent: Task | TaskTemplate;
  hasChecklistItems: boolean | undefined;
  visible?: boolean;
  focusableItemKey?: ChecklistFocusKey;
  onItemsRemoved?: () => void;
  editTrigger?: ChecklistEditTrigger;
  showAddItem?: boolean;
  className?: string;
};

type ChecklistItemsBaseProps = Omit<
  ChecklistItemsProps,
  "hasChecklistItems" | "visible"
>;

type ChecklistItemsViewProps = ChecklistItemsBaseProps & {
  items: ChecklistItem[];
};

const ChecklistItemsView = ({
  parent,
  focusableItemKey,
  onItemsRemoved = () => {},
  editTrigger = "doubleClick",
  showAddItem = false,
  className,
  items,
}: ChecklistItemsViewProps) => {
  const parentId = parent.id;
  const parentType = parent.type;
  const dispatch = useAsyncDispatch();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [closestEdge, setClosestEdge] = useState<Edge | null>(null);
  const isParentDropTargetEnabled = items.length === 0;
  const activeClosestEdge = isParentDropTargetEnabled ? closestEdge : null;

  const createItem = () => {
    void (async () => {
      const item = await dispatch(
        createChecklistItem({
          item: {
            parentId,
            parentType,
          },
        }),
      );
      captureWebAnalytics({
        name: "checklist_item_created",
        properties: { creation_method: "web" },
      });

      focusChecklistItem(item.id, { root: containerRef.current });
    })();
  };

  useEffect(() => {
    if (!isParentDropTargetEnabled) return;

    const containerElement = containerRef.current;
    if (!containerElement) return;

    const parentData = getDropModelData(parent);
    invariant(parentData);
    const dndData: DndModelData = { ...parentData, role: "checklist" };

    return dropTargetForElements({
      element: containerElement,
      canDrop: ({ source }) => canDropModelData(source.data, dndData),
      getData: ({ input, element }) =>
        attachClosestEdge(dndData, {
          input,
          element,
          allowedEdges: ["top", "bottom"],
        }),
      onDragEnter: (args) => setClosestEdge(getDropIndicatorEdge(args)),
      onDrag: (args) => setClosestEdge(getDropIndicatorEdge(args)),
      onDropTargetChange: (args) => setClosestEdge(getDropIndicatorEdge(args)),
      onDragLeave: () => setClosestEdge(null),
      onDrop: () => setClosestEdge(null),
    });
  }, [isParentDropTargetEnabled, parent]);

  if (items.length === 0 && !showAddItem) return null;

  return (
    <div
      ref={containerRef}
      data-checklist-container
      className={cn("relative border-t border-ring px-0 pt-2", className)}
    >
      {activeClosestEdge === "top" && (
        <DropChecklistIndicator direction="top" />
      )}
      {items.map((item) => (
        <ChecklistItemComp
          key={item.id}
          item={item}
          focusableItemKey={focusableItemKey}
          editTrigger={editTrigger}
          onItemsRemoved={onItemsRemoved}
        />
      ))}
      {showAddItem && (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            createItem();
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          className="mt-1 flex min-h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs text-content-tinted transition-colors hover:bg-task-panel-hover hover:text-content"
        >
          <Plus className="h-3.5 w-3.5 shrink-0" />
          Add checklist item
        </button>
      )}
      {activeClosestEdge === "bottom" && (
        <DropChecklistIndicator direction="bottom" />
      )}
    </div>
  );
};

const ChecklistItemsWithSelector = (props: ChecklistItemsBaseProps) => {
  const { parent } = props;
  const { data: items = [] } = useAsyncSelector({
    selector: checklistItemChildren,
    args: { parentId: parent.id, parentType: parent.type },
  });

  return <ChecklistItemsView {...props} items={items} />;
};

export const ChecklistItems = ({
  hasChecklistItems,
  visible: _visible,
  ...props
}: ChecklistItemsProps) => {
  if (hasChecklistItems === false) {
    if (!props.showAddItem) return null;

    return <ChecklistItemsView {...props} items={[]} />;
  }

  return <ChecklistItemsWithSelector {...props} />;
};
