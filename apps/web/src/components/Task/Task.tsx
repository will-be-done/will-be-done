import {
  cancelPendingCompletion,
  completeAfterAnimation,
  useTaskDoneFeedback,
} from "@/lib/taskDoneFeedback";
import { useCanEditSpace } from "@/components/spaceRoleContext";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import invariant from "tiny-invariant";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import {
  draggable,
  dropTargetForElements,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { dropTargetForExternal } from "@atlaskit/pragmatic-drag-and-drop/external/adapter";
import {
  attachClosestEdge,
  type Edge,
} from "@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge";
import { unstable_batchedUpdates } from "react-dom";
import { canDropModelData, getDropIndicatorEdge } from "@/lib/dnd/models";
import { setElementDragPreview } from "@/lib/dnd/dragPreview";
import { CheckboxComp, ChecklistItems } from "@/components/Checklist/Checklist";
import { focusChecklistItem } from "@/components/Checklist/focus";
import { TaskDropdownMenu } from "./DropdownMenu";
import { taskFloatingIconGroupClassName } from "./styles";
import { MoveModal } from "@/components/MoveTaskModel/MoveModel";
import { keptSectionOf } from "@/components/ProjectItemsList/keptInPlace.ts";
import { useGlobalListener } from "@/components/GlobalListener/hooks.tsx";
import { isInputElement } from "../../utils/isInputElement";
import {
  RichTextEditor,
  type RichTextEditorHandle,
  type RichTextExitKey,
} from "@/components/RichText/LazyRichTextEditor";
import { RichTextView } from "@/components/RichText/RichTextView";
import { viewTextOffset } from "@/components/RichText/caret";
import { useSavedRichText } from "@/components/RichText/useSavedRichText";
import {
  getDOMAdjacentStackedPlaceholder,
  getDOMColumnSiblingDropTarget,
  getDOMSiblings,
} from "@/components/Focus/domNavigation.ts";
import clsx from "clsx";
import { CircleDashed, Clock, RotateCw, StickyNote } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  addToDailyList,
  AnyModelType,
  appById,
  appDeleteModel,
  appHandleDrop,
  getDropModelData,
  Item,
  ListItem,
  listItemByIdOrDefault,
  type ListItemType,
  createDailyListIfNotPresent,
  createItem,
  createTaskNextToListItem,
  createNoteNextToSectionItem,
  createTaskTemplateFromTask,
  dailyListType,
  dailyEntryDateOfTask,
  dailyEntryByTaskId,
  trashTasks,
  getDMY,
  isTask,
  isTaskTemplate,
  isNote,
  moveNoteToProject,
  moveTaskToProject,
  moveTemplateToProject,
  noteById,
  Project,
  ProjectSection,
  projectSectionByIdOrDefault,
  projectSectionItemByIdOrDefault,
  projectSectionType,
  dailyEntryType,
  projectOfProjectSectionOrDefault,
  removeFromDailyList,
  removeFromStash,
  setListItemsSensitive,
  STASH_ID,
  stashEntryType,
  stashEntryByTaskId,
  stashType,
  type Task,
  taskOfModel,
  taskTemplateById,
  taskType,
  taskById,
  toggleTaskState,
  updateNote,
  updateTask,
  updateTemplate,
} from "@will-be-done/slices/space";
import { useNoteConversion } from "./useNoteConversion";
import { Sensitive } from "@/components/Sensitive/Sensitive";
import { revealSensitive } from "@/components/Sensitive/revealStore";
import { useAsyncDispatch } from "@will-be-done/hyperdb/react";
import { useUndoToast } from "@/store/undo";
import { useAsyncSelector, useSelectAsync } from "@will-be-done/hyperdb/react";
import {
  buildFocusKey,
  useFocusStore,
  parseColumnKey,
  scrollFocusedIntoView,
  prepareTextInputFocus,
  takePreparedTextInput,
} from "@/store/focusSlice.ts";

import { useCurrentDate } from "../DaysBoard/hooks";
import { differenceInCalendarDays, format, startOfDay } from "date-fns";
import { TaskDatePicker } from "./TaskDatePicker";
import { TemplateTimePicker } from "./TemplateTimePicker";
import { RepeatModal } from "@/components/RepeatModal/RepeatModal";
import {
  useItemDetailsEditRequest,
  useItemDetailsOpen,
} from "@/components/ItemDetails/ItemDetailsStore.ts";
import { useOpenProject } from "@/hooks/useOpenProject.ts";
import { useOpenItemPage } from "@/components/ItemPage/useOpenItemPage.ts";
import { captureWebAnalytics } from "@/lib/analytics";
import { formatTaskTime } from "@/lib/taskTime";
import { ProjectIcon } from "@/components/ui/emoji";
import {
  getDraggedSelectionKeys,
  hasMultiSelection,
  selectionDragData,
  useSelectionActions,
} from "@/components/Selection/useSelectionActions";
import { useClipboardStore } from "@/components/Selection/clipboard";
import { useAttachFiles } from "@/components/Attachments/attachmentFiles";
import { ItemCover } from "@/components/Attachments/ItemCover";
import { projectTintStyle } from "@/components/ProjectView/projectColor.ts";
import { SelectionDatePicker } from "@/components/Selection/SelectionDatePicker";

// Lights the card's own edge rather than the gap, which is too tight for a
// line between cards.
export const DropTaskIndicator = ({
  direction,
}: {
  direction: "top" | "bottom";
}) => {
  return (
    <div
      data-drop-indicator={direction}
      className={clsx(
        "pointer-events-none absolute inset-0 z-10 rounded-lg border-accent",
        direction == "top" ? "border-t-2" : "border-b-2",
      )}
    ></div>
  );
};

function captureTaskDeleted(task: Task) {
  captureWebAnalytics({
    name: "task_deleted",
    properties: {
      age_hours: Math.max(
        0,
        Math.round(((Date.now() - task.createdAt) / 3_600_000) * 10) / 10,
      ),
      deletion_method: "web",
      previous_state: task.state,
    },
  });
}

const getFocusKeyForColumnMoveTarget = (
  targetModelId: string,
  sourceModelType: ListItemType,
  targetColumnModelType: string,
  fallbackKey: ReturnType<typeof buildFocusKey>,
) => {
  if (targetColumnModelType === stashType) {
    return buildFocusKey(targetModelId, stashEntryType);
  }

  if (targetColumnModelType === dailyListType) {
    return buildFocusKey(targetModelId, dailyEntryType);
  }

  if (
    targetColumnModelType === projectSectionType &&
    (sourceModelType === dailyEntryType || sourceModelType === stashEntryType)
  ) {
    return buildFocusKey(targetModelId, taskType);
  }

  return fallbackKey;
};

export const PreloadedTaskComp = ({
  item,
  section,
  listItem,
  project,
  lastScheduleTime,
  scheduledTime,
  dailyListId,
  hasCheclistItems,

  displayedUnderProjectId,
  alwaysShowProject,
  newTaskParams,
  displayLastScheduleTime,
  centerScheduleDate,
  isOnTimeline,
}: {
  item: Item;
  section: ProjectSection;
  listItem: ListItem;
  project: Project;
  lastScheduleTime: Date | undefined;
  scheduledTime: string | null;
  dailyListId: string | undefined;
  hasCheclistItems: boolean | undefined;

  displayedUnderProjectId?: string;
  alwaysShowProject?: boolean;
  newTaskParams?: Partial<Task>;
  displayLastScheduleTime?: boolean;
  centerScheduleDate?: boolean;
  isOnTimeline?: boolean;
}) => {
  const dispatch = useAsyncDispatch();
  const taskDoneFeedback = useTaskDoneFeedback();
  const canEdit = useCanEditSpace();
  const deleteWithUndo = useUndoToast();

  const taskId = item.id;
  const date = useCurrentDate();
  const shouldHighlightTime =
    lastScheduleTime &&
    startOfDay(date) > lastScheduleTime &&
    isTask(item) &&
    item.state === "todo";
  const time = isTaskTemplate(item) ? item.time : scheduledTime;
  const showScheduleDate = displayLastScheduleTime && isTask(item);
  // The time sits in the footer's middle column; the single-day view also
  // centers the schedule date there.
  const hasCenteredFooter = !!time || (centerScheduleDate && showScheduleDate);
  const timeLabelNode = time && (
    <span className="flex shrink-0 items-center gap-0.5 whitespace-nowrap">
      <Clock className="size-2.5" />
      {formatTaskTime(time)}
    </span>
  );

  const [closestEdge, setClosestEdge] = useState<Edge | null>(null);
  const [isMoveModalOpen, setIsMoveModalOpen] = useState(false);
  const [isActionsOpen, setIsActionsOpen] = useState(false);
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const [isRepeatModalOpen, setIsRepeatModalOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);
  const titleEditorRef = useRef<RichTextEditorHandle | null>(null);
  const attachTitleFiles = useAttachFiles(item.type, taskId);
  const [titleCaretOffset, setTitleCaretOffset] = useState<number>();
  const datePickerAfterActionsCloseRef = useRef<"item" | "selection" | null>(
    null,
  );
  const [isSelectionDatePickerOpen, setIsSelectionDatePickerOpen] =
    useState(false);
  const [isMovingSelection, setIsMovingSelection] = useState(false);
  const focusableItemKey = buildFocusKey(listItem.id, listItem.type);

  const isFocused = useFocusStore(
    (s) => !s.isFocusDisabled && s.focusItemKey === focusableItemKey,
  );
  const isEditing = useFocusStore(
    (s) => !s.isFocusDisabled && s.editItemKey === focusableItemKey,
  );
  // Non-zero only while this item is part of a multi-selection.
  const selectionCount = useFocusStore((s) =>
    s.selectedKeys.includes(focusableItemKey) ? s.selectedKeys.length : 0,
  );
  const isSelected = selectionCount > 0;
  const isDraggedWithSelection = useFocusStore(
    (s) => s.isDraggingSelection && isSelected,
  );
  const isCut = useClipboardStore(
    (s) =>
      s.clipboard?.mode === "cut" &&
      s.clipboard.keys.includes(focusableItemKey),
  );
  const selection = useSelectionActions();
  const select = useSelectAsync();
  const openProject = useOpenProject();
  const openItemPage = useOpenItemPage();

  const persistTitleDoc = useCallback(
    async (titleDoc: string) => {
      if (isTask(item)) {
        if (
          !(await select({
            selector: taskById,
            args: { id: taskId },
          }))
        ) {
          throw new Error("Task no longer exists");
        }

        await dispatch(
          updateTask({
            id: taskId,
            task: {
              titleDoc,
            },
          }),
        );
        return;
      }

      if (isTaskTemplate(item)) {
        if (
          !(await select({
            selector: taskTemplateById,
            args: { id: taskId },
          }))
        ) {
          throw new Error("Task template no longer exists");
        }

        await dispatch(
          updateTemplate({
            id: taskId,
            template: {
              titleDoc,
            },
          }),
        );
        return;
      }

      if (isNote(item)) {
        if (!(await select({ selector: noteById, args: { id: taskId } }))) {
          throw new Error("Note no longer exists");
        }

        await dispatch(updateNote({ id: taskId, note: { titleDoc } }));
      }
    },
    [item, dispatch, select, taskId],
  );

  const {
    text: displayedTitle,
    doc: titleDoc,
    saveDoc: saveTitleDoc,
  } = useSavedRichText(item.title, item.titleDoc, "title", persistTitleDoc);
  const flushEditedTitle = useCallback(() => {
    titleEditorRef.current?.flush();
  }, []);

  const moveFocusPastTick = useCallback(
    async (taskState: "todo" | "done") => {
      if (!isFocused) return;
      const [upKey, downKey] = getDOMSiblings(focusableItemKey);

      const upModel = upKey
        ? await select({
            selector: appById,
            args: {
              id: parseColumnKey(upKey).id,
              modelType: parseColumnKey(upKey).type,
            },
          })
        : undefined;
      const downModel = downKey
        ? await select({
            selector: appById,
            args: {
              id: parseColumnKey(downKey).id,
              modelType: parseColumnKey(downKey).type,
            },
          })
        : undefined;

      const upTask =
        upModel?.type !== projectSectionType && upModel
          ? await select({ selector: taskOfModel, args: { model: upModel } })
          : undefined;
      const downTask =
        downModel?.type !== projectSectionType && downModel
          ? await select({ selector: taskOfModel, args: { model: downModel } })
          : undefined;

      if (downTask && downTask.state === taskState) {
        useFocusStore.getState().focusByKey(downKey!);
      } else if (upTask && upTask.state === taskState) {
        useFocusStore.getState().focusByKey(upKey!);
      }
    },
    [focusableItemKey, isFocused, select],
  );

  const commitToggle = useCallback(
    async (taskState: "todo" | "done") => {
      // A delayed completion skips a task toggled another way meanwhile.
      const task = await select({ selector: taskById, args: { id: taskId } });
      if (task?.state !== taskState) return;
      await dispatch(toggleTaskState({ taskId }));
      captureWebAnalytics({
        name: taskState === "todo" ? "task_completed" : "task_reopened",
        properties: {
          age_hours: Math.max(
            0,
            Math.round(((Date.now() - task.createdAt) / 3_600_000) * 10) / 10,
          ),
        },
      });
    },
    [dispatch, select, taskId],
  );

  const toggleTask = useCallback(() => {
    if (!isTask(item)) return;
    void commitToggle(item.state);
    void moveFocusPastTick(item.state);
  }, [commitToggle, item, moveFocusPastTick]);

  const handleTick = useCallback(() => {
    if (!isTask(item)) return;
    if (cancelPendingCompletion(taskId)) return;
    if (item.state !== "todo" || !canEdit) return toggleTask();

    taskDoneFeedback([taskId]);
    void moveFocusPastTick("todo");
    completeAfterAnimation(taskId, () => void commitToggle("todo"));
  }, [
    canEdit,
    commitToggle,
    item,
    moveFocusPastTick,
    taskDoneFeedback,
    taskId,
    toggleTask,
  ]);

  const handleDelete = useCallback(() => {
    const [upKey, downKey] = getDOMSiblings(focusableItemKey);

    flushEditedTitle();
    void (async () => {
      await deleteWithUndo(() =>
        dispatch(appDeleteModel({ id: listItem.id, modelType: listItem.type })),
      );
      if (isTask(item) && listItem.type === taskType) {
        captureTaskDeleted(item);
      } else if (
        isTask(item) &&
        listItem.type === dailyEntryType &&
        lastScheduleTime
      ) {
        captureWebAnalytics({
          name: "task_unscheduled",
          properties: {
            previous_days_ahead: differenceInCalendarDays(
              lastScheduleTime,
              new Date(),
            ),
            unscheduling_method: "delete_daily_entry",
          },
        });
      }
    })();

    if (downKey) {
      useFocusStore.getState().focusByKey(downKey);
    } else if (upKey) {
      useFocusStore.getState().focusByKey(upKey);
    } else {
      useFocusStore.getState().resetFocus();
    }
  }, [
    listItem.id,
    listItem.type,
    dispatch,
    deleteWithUndo,
    flushEditedTitle,
    focusableItemKey,
    item,
    lastScheduleTime,
  ]);

  const handleMoveColumn = useCallback(
    (direction: "left" | "right") => {
      const dropTarget = getDOMColumnSiblingDropTarget(
        focusableItemKey,
        direction,
      );

      if (!dropTarget) return;

      const { id, type } = parseColumnKey(dropTarget.targetKey);

      void (async () => {
        await dispatch(
          appHandleDrop({
            id: id,
            modelType: type as AnyModelType,
            dropId: listItem.id,
            dropModelType: listItem.type,
            edge: dropTarget.edge,
          }),
        );

        let targetModelId = taskId;
        if (dropTarget.targetColumnModel.type === stashType) {
          const entry = await select({
            selector: stashEntryByTaskId,
            args: { taskId },
          });
          if (entry) targetModelId = entry.id;
        } else if (dropTarget.targetColumnModel.type === dailyListType) {
          const entry = await select({
            selector: dailyEntryByTaskId,
            args: { taskId },
          });
          if (entry) targetModelId = entry.id;
        }
        const targetFocusKey = getFocusKeyForColumnMoveTarget(
          targetModelId,
          listItem.type,
          dropTarget.targetColumnModel.type,
          focusableItemKey,
        );

        setTimeout(() => {
          if (targetFocusKey !== focusableItemKey) {
            useFocusStore.getState().focusByKey(targetFocusKey);
            return;
          }

          const el = document.querySelector<HTMLElement>(
            `[data-focusable-key="${focusableItemKey}"]`,
          );
          if (el) {
            el.focus({ preventScroll: true });
            scrollFocusedIntoView(el);
          }
        }, 0);
      })();
    },
    [listItem.id, listItem.type, dispatch, focusableItemKey, select, taskId],
  );

  const handleMoveStacked = useCallback(
    (direction: "up" | "down") => {
      const [upKey, downKey] = getDOMSiblings(focusableItemKey, {
        forMove: true,
      });

      let targetKey = direction === "up" ? upKey : downKey;
      let crossedBoundary = false;

      if (targetKey) {
        const currentColumn = document
          .querySelector(`[data-focusable-key="${focusableItemKey}"]`)
          ?.closest("[data-focus-column]");
        const targetColumn = document
          .querySelector(`[data-focusable-key="${targetKey}"]`)
          ?.closest("[data-focus-column]");
        crossedBoundary = currentColumn !== targetColumn;
      } else {
        targetKey = getDOMAdjacentStackedPlaceholder(
          focusableItemKey,
          direction,
        );
        crossedBoundary = targetKey !== null;
      }

      if (!targetKey) return;

      const { id, type } = parseColumnKey(targetKey);
      const targetColumn = document
        .querySelector(`[data-focusable-key="${targetKey}"]`)
        ?.closest("[data-focus-column]");
      const targetColumnModelType = targetColumn?.getAttribute(
        "data-column-model-type",
      );
      if (!targetColumn || !targetColumnModelType) return;
      const edge: Edge = crossedBoundary
        ? direction === "up"
          ? "bottom"
          : "top"
        : direction === "up"
          ? "top"
          : "bottom";

      void (async () => {
        await dispatch(
          appHandleDrop({
            id: id,
            modelType: type,
            dropId: listItem.id,
            dropModelType: listItem.type,
            edge: edge,
          }),
        );

        let targetModelId = taskId;
        if (targetColumnModelType === stashType) {
          const entry = await select({
            selector: stashEntryByTaskId,
            args: { taskId },
          });
          if (entry) targetModelId = entry.id;
        } else if (targetColumnModelType === dailyListType) {
          const entry = await select({
            selector: dailyEntryByTaskId,
            args: { taskId },
          });
          if (entry) targetModelId = entry.id;
        }
        const targetFocusKey = getFocusKeyForColumnMoveTarget(
          targetModelId,
          listItem.type,
          targetColumnModelType,
          focusableItemKey,
        );

        setTimeout(() => {
          if (targetFocusKey !== focusableItemKey) {
            useFocusStore.getState().focusByKey(targetFocusKey);
            return;
          }

          const el = document.querySelector<HTMLElement>(
            `[data-focusable-key="${focusableItemKey}"]`,
          );
          if (el) {
            el.focus({ preventScroll: true });
            scrollFocusedIntoView(el);
          }
        }, 0);
      })();
    },
    [listItem.id, listItem.type, dispatch, focusableItemKey, select, taskId],
  );

  const handleAddChecklistItem = useCallback(() => {
    if (!isTask(item) && !isTaskTemplate(item)) return;

    useFocusStore.getState().focusByKey(focusableItemKey, true);
    useFocusStore.getState().resetEdit();

    void (async () => {
      const checklistItem = await dispatch(
        createItem({
          item: {
            parentId: item.id,
            parentType: item.type,
          },
        }),
      );
      captureWebAnalytics({
        name: "checklist_item_created",
        properties: { creation_method: "web" },
      });

      focusChecklistItem(checklistItem.id, { root: ref.current });
    })();
  }, [item, dispatch, focusableItemKey]);

  const handleAddSiblingTask = useCallback(
    (position: "after" | "before") => {
      if (isTask(item) && item.state === "done") return;

      const projectSectionId =
        listItem.id === item.id ? keptSectionOf(item.id) : undefined;

      if (isNote(item)) {
        void (async () => {
          const note = await dispatch(
            createNoteNextToSectionItem({
              itemId: item.id,
              position,
              projectSectionId,
            }),
          );
          unstable_batchedUpdates(() => {
            useFocusStore
              .getState()
              .editByKey(buildFocusKey(note.id, note.type));
          });
        })();
        return;
      }

      void (async () => {
        const newBox = await dispatch(
          createTaskNextToListItem({
            listItem: listItem,
            position: position,
            taskParams: newTaskParams,
            projectSectionId,
          }),
        );
        const location =
          listItem.type === dailyEntryType
            ? "daily_list"
            : listItem.type === stashEntryType
              ? "stash"
              : "project";
        captureWebAnalytics({
          name: "task_created",
          properties: { creation_method: "sibling", location },
        });
        unstable_batchedUpdates(() => {
          useFocusStore
            .getState()
            .editByKey(buildFocusKey(newBox.id, newBox.type));
        });
      })();
    },
    [item, listItem, dispatch, newTaskParams],
  );

  const handleOpenMoveModal = useCallback(() => {
    // NOTE: this is needed to restore Focus back correctly after modal close
    ref.current?.focus();
    setIsMovingSelection(false);
    setIsMoveModalOpen(true);
  }, []);

  const handleOpenSelectionMoveModal = useCallback(() => {
    ref.current?.focus();
    setIsMovingSelection(true);
    setIsMoveModalOpen(true);
  }, []);

  const handleOpenSelectionDatePicker = useCallback(() => {
    ref.current?.focus();
    setIsSelectionDatePickerOpen(true);
  }, []);

  const handleOpenProject = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      openProject(project.id, isTask(item) ? item : undefined);
    },
    [item, openProject, project.id],
  );

  const handleOpenDatePicker = useCallback(() => {
    ref.current?.focus();
    setIsDatePickerOpen(true);
  }, []);

  const handleOpenDatePickerAfterActionsClose = useCallback(() => {
    datePickerAfterActionsCloseRef.current = "item";
    setIsActionsOpen(false);
  }, []);

  const handleOpenSelectionDatePickerAfterActionsClose = useCallback(() => {
    datePickerAfterActionsCloseRef.current = "selection";
    setIsActionsOpen(false);
  }, []);

  const handleScheduleToday = useCallback(() => {
    if (!isTask(item)) return;

    void (async () => {
      const dailyList = await dispatch(
        createDailyListIfNotPresent({ date: getDMY(date) }),
      );

      await dispatch(
        addToDailyList({
          taskId: taskId,
          dailyListId: dailyList.id,
          position: "append",
        }),
      );
      if (lastScheduleTime) {
        captureWebAnalytics({
          name: "task_rescheduled",
          properties: {
            days_ahead: 0,
            previous_days_ahead: differenceInCalendarDays(
              lastScheduleTime,
              new Date(),
            ),
            scheduling_method: "today_shortcut",
          },
        });
      } else {
        captureWebAnalytics({
          name: "task_scheduled",
          properties: { days_ahead: 0, scheduling_method: "today_shortcut" },
        });
      }
    })();
  }, [item, date, dispatch, lastScheduleTime, taskId]);

  const handleResetSchedule = useCallback(() => {
    if (!isTask(item) || !lastScheduleTime) return;

    void (async () => {
      await dispatch(removeFromDailyList({ taskId: taskId }));
      captureWebAnalytics({
        name: "task_unscheduled",
        properties: {
          previous_days_ahead: differenceInCalendarDays(
            lastScheduleTime,
            new Date(),
          ),
          unscheduling_method: "reset_action",
        },
      });
    })();
  }, [item, dispatch, lastScheduleTime, taskId]);

  const handleUnstashTask = useCallback(() => {
    const [upKey, downKey] = getDOMSiblings(focusableItemKey);

    void dispatch(removeFromStash({ taskId }));

    if (downKey) {
      useFocusStore.getState().focusByKey(downKey);
    } else if (upKey) {
      useFocusStore.getState().focusByKey(upKey);
    } else {
      useFocusStore.getState().resetFocus();
    }
  }, [dispatch, focusableItemKey, taskId]);

  const handleStashTask = useCallback(() => {
    if (
      !isTask(item) ||
      item.state !== "todo" ||
      listItem.type === stashEntryType
    ) {
      return;
    }

    const [upKey, downKey] = getDOMSiblings(focusableItemKey);

    void dispatch(
      appHandleDrop({
        id: STASH_ID,
        modelType: stashType,
        dropId: listItem.id,
        dropModelType: listItem.type,
        edge: "top",
      }),
    );

    if (downKey) {
      useFocusStore.getState().focusByKey(downKey);
    } else if (upKey) {
      useFocusStore.getState().focusByKey(upKey);
    } else {
      useFocusStore.getState().resetFocus();
    }
  }, [item, listItem.id, listItem.type, dispatch, focusableItemKey]);

  const handleConvertToTemplate = useCallback(() => {
    if (!isTask(item) || item.templateId) return;

    ref.current?.focus();
    setIsRepeatModalOpen(true);
  }, [item]);

  const handleConvertToTemplateConfirm = useCallback(
    (ruleString: string) => {
      if (!isTask(item) || item.templateId) return;

      setIsRepeatModalOpen(false);
      flushEditedTitle();

      void (async () => {
        const task =
          (await select({ selector: taskById, args: { id: taskId } })) ?? item;
        const template = await dispatch(
          createTaskTemplateFromTask({
            task: task,
            now: Date.now(),
            data: {
              repeatRule: ruleString,
            },
          }),
        );
        captureWebAnalytics({
          name: "task_template_created",
          properties: {
            creation_method: "web",
            source: "task_conversion",
          },
        });

        useFocusStore
          .getState()
          .focusByKey(buildFocusKey(template.id, template.type));
      })();
    },
    [item, dispatch, flushEditedTitle, select, taskId],
  );

  const noteConversion = useNoteConversion();
  const handleConvertToNote = useCallback(() => {
    if (!isTask(item)) return;

    flushEditedTitle();
    void noteConversion.toNote(taskId);
  }, [item, flushEditedTitle, noteConversion, taskId]);

  const handleConvertToTask = useCallback(() => {
    if (!isNote(item)) return;

    flushEditedTitle();
    void noteConversion.toTask(taskId);
  }, [item, flushEditedTitle, noteConversion, taskId]);

  const handleToggleSensitive = useCallback(() => {
    void dispatch(
      setListItemsSensitive({
        listItems: [{ id: listItem.id, modelType: listItem.type }],
        sensitive: !item.sensitive,
      }),
    );
  }, [dispatch, item.sensitive, listItem.id, listItem.type]);

  const handleConvertToTemplateCancel = useCallback(() => {
    setIsRepeatModalOpen(false);
    ref.current?.focus({ preventScroll: true });
  }, []);

  const focusTaskOnOverlayCloseAutoFocus = useCallback((event: Event) => {
    event.preventDefault();

    const datePicker = datePickerAfterActionsCloseRef.current;
    if (datePicker) {
      datePickerAfterActionsCloseRef.current = null;
      if (datePicker === "item") setIsDatePickerOpen(true);
      else setIsSelectionDatePickerOpen(true);
      return;
    }

    ref.current?.setAttribute("data-suppress-focus-visible", "true");
    ref.current?.focus({ preventScroll: true });
  }, []);

  const handleTaskShortcutKeyDown = useCallback(
    (
      e: KeyboardEvent | React.KeyboardEvent,
      source: "task" | "actionsMenu" = "task",
    ) => {
      const isActionsMenuSource = source === "actionsMenu";
      const focusState = useFocusStore.getState();
      const isSomethingEditing =
        !focusState.isFocusDisabled && !!focusState.editItemKey;
      const isFocusDisabled = focusState.isFocusDisabled;
      const runShortcutAction = (
        action: () => void,
        options?: { skipActionsCloseAutoFocus?: boolean },
      ) => {
        e.preventDefault();

        if (isActionsMenuSource) {
          e.stopPropagation();
          setIsActionsOpen(false);
          window.setTimeout(action, 0);
          return options?.skipActionsCloseAutoFocus ?? false;
        }

        action();
        return false;
      };

      if (isSomethingEditing) return false;
      if (!isFocused) return false;
      if (isActionsOpen && !isActionsMenuSource) return false;
      if (isDatePickerOpen || isSelectionDatePickerOpen) return false;
      if (isFocusDisabled || e.defaultPrevented) return false;

      const target =
        e.target instanceof Element ? e.target : document.activeElement;
      if (target && isInputElement(target)) return false;

      const noModifiers = !(e.shiftKey || e.ctrlKey || e.metaKey || e.altKey);

      const isOpenActions = noModifiers && e.code === "KeyA";
      const isAddAfter = noModifiers && e.code === "KeyO";
      const isAddBefore = e.shiftKey && e.code === "KeyO";

      const isDeleteDailyEntryTask =
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        e.code === "Backspace" &&
        listItem.type === dailyEntryType;

      const isMoveUp = e.ctrlKey && (e.code === "ArrowUp" || e.code == "KeyK");
      const isMoveDown =
        e.ctrlKey && (e.code === "ArrowDown" || e.code == "KeyJ");
      const isMoveLeft =
        e.ctrlKey && (e.code === "ArrowLeft" || e.code == "KeyH");
      const isMoveRight =
        e.ctrlKey && (e.code === "ArrowRight" || e.code == "KeyL");
      const isScheduleDate = noModifiers && e.code === "KeyS";
      const isScheduleToday = noModifiers && e.code === "KeyT";
      const isResetSchedule = noModifiers && e.code === "KeyR";
      const isStashTask =
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.code === "KeyS";
      const isConvertToTemplate =
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.code === "KeyT";
      const isToggleSensitive =
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.code === "KeyH";

      if (hasMultiSelection()) {
        const nature =
          e.code === "Digit1"
            ? "red"
            : e.code === "Digit2"
              ? "green"
              : e.code === "Digit3"
                ? "unknown"
                : null;

        if (nature && noModifiers) {
          return runShortcutAction(() => void selection.setNature(nature));
        } else if (
          (e.metaKey || e.ctrlKey) &&
          !e.shiftKey &&
          e.code === "Backspace"
        ) {
          return runShortcutAction(() => void selection.trash());
        } else if (e.code === "Space" && noModifiers) {
          return runShortcutAction(() => void selection.toggleDone());
        } else if (isOpenActions && !isActionsMenuSource) {
          return runShortcutAction(() => setIsActionsOpen(true));
        } else if (e.code === "KeyM" && noModifiers) {
          return runShortcutAction(handleOpenSelectionMoveModal, {
            skipActionsCloseAutoFocus: true,
          });
        } else if (isScheduleDate) {
          if (isActionsMenuSource) {
            e.preventDefault();
            e.stopPropagation();
            handleOpenSelectionDatePickerAfterActionsClose();
            return false;
          }

          return runShortcutAction(handleOpenSelectionDatePicker, {
            skipActionsCloseAutoFocus: true,
          });
        } else if (isScheduleToday) {
          return runShortcutAction(() => void selection.schedule(date));
        } else if (isResetSchedule) {
          return runShortcutAction(() => void selection.unschedule());
        } else if (isStashTask) {
          return runShortcutAction(() => void selection.stash());
        } else if (isToggleSensitive) {
          return runShortcutAction(() => void selection.toggleSensitive());
        } else if (isMoveLeft || isMoveRight) {
          return runShortcutAction(
            () => void selection.moveColumn(isMoveLeft ? "left" : "right"),
          );
        } else if (isMoveUp || isMoveDown) {
          return runShortcutAction(
            () => void selection.moveStacked(isMoveUp ? "up" : "down"),
          );
        } else if (
          (e.code === "Backspace" || e.code === "KeyD" || e.code === "KeyX") &&
          noModifiers
        ) {
          return runShortcutAction(() => void selection.delete());
        }

        return false;
      }

      if (e.code === "Digit1" && noModifiers) {
        return runShortcutAction(() => {
          if (isTask(item)) {
            void dispatch(updateTask({ id: taskId, task: { nature: "red" } }));
          } else if (isTaskTemplate(item)) {
            void dispatch(
              updateTemplate({
                id: taskId,
                template: {
                  nature: "red",
                },
              }),
            );
          }
        });
      } else if (e.code === "Digit2" && noModifiers) {
        return runShortcutAction(() => {
          if (isTask(item)) {
            void dispatch(
              updateTask({ id: taskId, task: { nature: "green" } }),
            );
          } else if (isTaskTemplate(item)) {
            void dispatch(
              updateTemplate({
                id: taskId,
                template: {
                  nature: "green",
                },
              }),
            );
          }
        });
      } else if (e.code === "Digit3" && noModifiers) {
        return runShortcutAction(() => {
          if (isTask(item)) {
            void dispatch(
              updateTask({ id: taskId, task: { nature: "unknown" } }),
            );
          } else if (isTaskTemplate(item)) {
            void dispatch(
              updateTemplate({
                id: taskId,
                template: {
                  nature: "unknown",
                },
              }),
            );
          }
        });
      } else if (isDeleteDailyEntryTask) {
        return runShortcutAction(() => {
          const [upKey, downKey] = getDOMSiblings(focusableItemKey);

          void (async () => {
            await deleteWithUndo(() => dispatch(trashTasks({ ids: [taskId] })));
            if (isTask(item)) captureTaskDeleted(item);
          })();

          if (downKey) {
            useFocusStore.getState().focusByKey(downKey);
          } else if (upKey) {
            useFocusStore.getState().focusByKey(upKey);
          } else {
            useFocusStore.getState().resetFocus();
          }
        });
      } else if (e.code === "Space" && noModifiers) {
        return runShortcutAction(handleTick);
      } else if (isOpenActions && !isActionsMenuSource) {
        return runShortcutAction(() => setIsActionsOpen(true));
      } else if (e.code === "KeyM" && noModifiers) {
        return runShortcutAction(handleOpenMoveModal, {
          skipActionsCloseAutoFocus: true,
        });
      } else if (isScheduleDate && (isTask(item) || isTaskTemplate(item))) {
        if (isActionsMenuSource) {
          e.preventDefault();
          e.stopPropagation();
          handleOpenDatePickerAfterActionsClose();
          return false;
        }

        return runShortcutAction(handleOpenDatePicker, {
          skipActionsCloseAutoFocus: true,
        });
      } else if (isScheduleToday && isTask(item)) {
        return runShortcutAction(handleScheduleToday);
      } else if (isResetSchedule && isTask(item)) {
        return runShortcutAction(handleResetSchedule);
      } else if (isStashTask && isTask(item)) {
        return runShortcutAction(handleStashTask);
      } else if (isConvertToTemplate && isTask(item) && !item.templateId) {
        return runShortcutAction(handleConvertToTemplate, {
          skipActionsCloseAutoFocus: true,
        });
      } else if (isToggleSensitive) {
        return runShortcutAction(handleToggleSensitive);
      } else if (e.code === "KeyC" && noModifiers) {
        return runShortcutAction(handleAddChecklistItem, {
          skipActionsCloseAutoFocus: true,
        });
      } else if (isMoveLeft || isMoveRight) {
        return runShortcutAction(() =>
          handleMoveColumn(isMoveLeft ? "left" : "right"),
        );
      } else if (isMoveUp || isMoveDown) {
        return runShortcutAction(() =>
          handleMoveStacked(isMoveUp ? "up" : "down"),
        );
      } else if (
        (e.code === "Backspace" || e.code === "KeyD" || e.code === "KeyX") &&
        noModifiers
      ) {
        return runShortcutAction(handleDelete);
      } else if ((e.code === "Enter" || e.code === "KeyI") && noModifiers) {
        return runShortcutAction(
          () => {
            useFocusStore.getState().editByKey(focusableItemKey);
            titleEditorRef.current?.focusEnd();
          },
          { skipActionsCloseAutoFocus: true },
        );
      } else if (e.code === "KeyE" && noModifiers) {
        return runShortcutAction(
          () => {
            useItemDetailsOpen.getState().setOpen(true);
            useItemDetailsEditRequest.getState().editDescription(taskId);
          },
          { skipActionsCloseAutoFocus: true },
        );
      } else if (isAddAfter || isAddBefore) {
        if (isTask(item) && item.state === "done") return false;

        return runShortcutAction(
          () => handleAddSiblingTask(isAddAfter ? "after" : "before"),
          { skipActionsCloseAutoFocus: true },
        );
      }

      return false;
    },
    [
      item,
      taskId,
      listItem.type,
      date,
      dispatch,
      deleteWithUndo,
      focusableItemKey,
      selection,
      handleOpenSelectionDatePicker,
      handleOpenSelectionDatePickerAfterActionsClose,
      handleOpenSelectionMoveModal,
      isSelectionDatePickerOpen,
      handleAddChecklistItem,
      handleAddSiblingTask,
      handleConvertToTemplate,
      handleDelete,
      handleMoveColumn,
      handleMoveStacked,
      handleOpenDatePicker,
      handleOpenDatePickerAfterActionsClose,
      handleOpenMoveModal,
      handleResetSchedule,
      handleScheduleToday,
      handleStashTask,
      handleTick,
      handleToggleSensitive,
      isActionsOpen,
      isDatePickerOpen,
      isFocused,
    ],
  );

  useGlobalListener("keydown", handleTaskShortcutKeyDown);

  const handleAddTaskAfter = useCallback(() => {
    handleAddSiblingTask("after");
  }, [handleAddSiblingTask]);

  const handleAddTaskBefore = useCallback(() => {
    handleAddSiblingTask("before");
  }, [handleAddSiblingTask]);

  const handleMoveUp = useCallback(() => {
    handleMoveStacked("up");
  }, [handleMoveStacked]);

  const handleMoveDown = useCallback(() => {
    handleMoveStacked("down");
  }, [handleMoveStacked]);

  const handleMoveLeft = useCallback(() => {
    handleMoveColumn("left");
  }, [handleMoveColumn]);

  const handleMoveRight = useCallback(() => {
    handleMoveColumn("right");
  }, [handleMoveColumn]);

  const handleActionsShortcutKeyDown = useCallback(
    (event: React.KeyboardEvent) =>
      handleTaskShortcutKeyDown(event, "actionsMenu"),
    [handleTaskShortcutKeyDown],
  );

  // useGlobalListener("mousedown", (e: MouseEvent) => {
  //   const isFocusDisabled = focusSlice.isFocusDisabled(store.getState());
  //
  //   if (
  //     isFocused &&
  //     ref.current &&
  //     !ref.current.contains(e.target as Node) &&
  //     !isFocusDisabled &&
  //     !e.defaultPrevented
  //   ) {
  //     focusSlice.resetFocus(store);
  //   }
  // });

  const handleMove = (projectId: string) => {
    setIsMoveModalOpen(false);

    if (isMovingSelection) {
      void selection.moveToProject(projectId);
      return;
    }

    if (isTask(item)) {
      void dispatch(
        moveTaskToProject({ taskId: taskId, projectId: projectId }),
      );
    } else if (isTaskTemplate(item)) {
      void dispatch(
        moveTemplateToProject({ templateId: taskId, projectId: projectId }),
      );
    } else if (isNote(item)) {
      void dispatch(moveNoteToProject({ noteId: taskId, projectId }));
    }
  };

  const suspendItemDragForInput = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const target =
        event.target instanceof Element ? event.target : document.activeElement;

      if (!target || !isInputElement(target)) return;

      ref.current?.setAttribute("draggable", "false");
    },
    [],
  );

  const restoreItemDrag = useCallback(() => {
    ref.current?.setAttribute("draggable", "true");
  }, []);

  const handleSelectionMouseDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const isToggle = event.metaKey || event.ctrlKey;
      if (event.button !== 0 || isEditing || (!isToggle && !event.shiftKey)) {
        return;
      }
      if (
        event.target instanceof Element &&
        event.target.closest("button, a, input, textarea, [contenteditable]")
      ) {
        return;
      }

      // Keep the browser from moving focus (and the anchor) or selecting text.
      event.preventDefault();

      const store = useFocusStore.getState();
      if (isToggle) store.toggleSelected(focusableItemKey);
      else store.selectRangeTo(focusableItemKey);

      const focusKey = useFocusStore.getState().focusItemKey;
      document
        .querySelector<HTMLElement>(`[data-focusable-key="${focusKey}"]`)
        ?.focus({ preventScroll: true });
    },
    [focusableItemKey, isEditing],
  );

  const handleClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (event.shiftKey || event.metaKey || event.ctrlKey) return;

      const store = useFocusStore.getState();
      // Clicks inside portaled popovers bubble here through React.
      if (
        event.target instanceof Node &&
        event.currentTarget.contains(event.target)
      ) {
        store.clearSelection();
      }
      store.focusByKey(focusableItemKey, true);
    },
    [focusableItemKey],
  );

  const selectionMenuHandlers = useMemo(
    () => ({
      onMarkDone: () => void selection.toggleDone(),
      onMoveToProject: handleOpenSelectionMoveModal,
      onStashTask: () => void selection.stash(),
      onChangeDate: handleOpenSelectionDatePickerAfterActionsClose,
      onScheduleToday: () => void selection.schedule(date),
      onResetSchedule: () => void selection.unschedule(),
      onToggleSensitive: () => void selection.toggleSensitive(),
      onMoveUp: () => void selection.moveStacked("up"),
      onMoveDown: () => void selection.moveStacked("down"),
      onMoveLeft: () => void selection.moveColumn("left"),
      onMoveRight: () => void selection.moveColumn("right"),
      onDelete: () => void selection.delete(),
    }),
    [
      selection,
      date,
      handleOpenSelectionMoveModal,
      handleOpenSelectionDatePickerAfterActionsClose,
    ],
  );

  useEffect(() => {
    const element = ref.current;
    invariant(element);
    const dndData = getDropModelData(
      listItem,
      isTask(item) ? item : undefined,
      dailyListId,
    );
    invariant(dndData);

    return combine(
      draggable({
        element: element,
        getInitialData: () => ({
          ...dndData,
          ...selectionDragData(focusableItemKey),
        }),
        onGenerateDragPreview: ({ location, source, nativeSetDragImage }) => {
          setElementDragPreview({
            source: source.element,
            input: location.current.input,
            nativeSetDragImage,
            count: getDraggedSelectionKeys(source.data)?.length,
          });
        },
      }),
      dropTargetForExternal({
        element: element,
      }),
      dropTargetForElements({
        element: element,
        canDrop: ({ source }) =>
          canDropModelData(source.data, dndData) &&
          !getDraggedSelectionKeys(source.data)?.includes(focusableItemKey),
        getData: ({ input, element }) =>
          attachClosestEdge(dndData, {
            input,
            element,
            allowedEdges: ["top", "bottom"],
          }),
        onDragEnter: (args) => setClosestEdge(getDropIndicatorEdge(args)),
        onDrag: (args) => setClosestEdge(getDropIndicatorEdge(args)),
        onDropTargetChange: (args) =>
          setClosestEdge(getDropIndicatorEdge(args)),
        onDragLeave: () => {
          setClosestEdge(null);
        },
        onDrop: () => {
          setClosestEdge(null);
        },
      }),
    );
  }, [item, listItem, dailyListId, focusableItemKey]);

  const handleChecklistItemsRemoved = useCallback(() => {
    useFocusStore.getState().editByKey(focusableItemKey);
  }, [focusableItemKey]);

  // useEffect(() => {
  //   if (isFocused) {
  //     const el = ref.current;
  //     if (!el) return;
  //
  //     // el.scrollIntoView({
  //     //   behavior: "smooth",
  //     //   block: "center",
  //     //   inline: "center",
  //     // });
  //   }
  // }, [isFocused]);

  const handleTitleExit = useCallback(
    (key: RichTextExitKey) => {
      useFocusStore.getState().resetEdit();
      if (key === "Enter" && !(isTask(item) && item.state === "done")) {
        // Holds keys typed before the new task's editor mounts, which the row
        // would otherwise take as shortcuts.
        prepareTextInputFocus();
        handleAddSiblingTask("after");
      } else {
        ref.current?.focus();
      }
    },
    [handleAddSiblingTask, item],
  );

  const handleTitleFocus = useCallback(() => {
    if (item.sensitive) revealSensitive(item.id);
    const typed = takePreparedTextInput();
    if (typed) titleEditorRef.current?.insertText(typed);
    setTitleCaretOffset(undefined);
    useFocusStore.getState().editByKey(focusableItemKey);
  }, [focusableItemKey, item.id, item.sensitive]);

  const handleTitleBlur = useCallback(() => {
    // The blur lands a tick late, after Enter may have started the next task.
    const focus = useFocusStore.getState();
    if (focus.editItemKey === focusableItemKey) focus.resetEdit();
  }, [focusableItemKey]);

  // const [isHidden, setIsHidden] = useState(false);
  // const isSelfDragging = dragId === listItem.id;
  // useEffect(() => {
  //   const id = setTimeout(() => {
  //     setIsHidden(
  //       (dndState?.type === "dragging" || dndState?.type === "preview") &&
  //         !isSelfDragging,
  //     );
  //   }, 40);
  //
  //   return () => {
  //     clearTimeout(id);
  //   };
  // }, [dndState, isHidden, isSelfDragging]);
  //
  // console.log(
  //   "isSelfDragging",
  //   "dndState",
  //   dndState.type,
  //   "isSelfDragging",
  //   isSelfDragging,
  // );
  //
  // console.log("isHidden", isHidden);

  const datePickerNode = showScheduleDate && (
    <TaskDatePicker
      taskId={taskId}
      currentDate={lastScheduleTime}
      open={isDatePickerOpen}
      onOpenChange={setIsDatePickerOpen}
      onCloseAutoFocus={focusTaskOnOverlayCloseAutoFocus}
      trigger={
        <button
          type="button"
          className={cn(
            "flex shrink-0 items-center gap-1 whitespace-nowrap px-1.5 py-0.5 rounded transition-colors cursor-pointer",
            "hover:bg-black/5 dark:hover:bg-white/5",
            shouldHighlightTime ? "text-amber-400" : "hover:text-content",
          )}
          onClick={(e) => {
            e.stopPropagation();
          }}
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            className="shrink-0"
          >
            <rect
              x="0.5"
              y="1.5"
              width="9"
              height="8"
              rx="1.5"
              stroke="currentColor"
            />
            <path
              d="M3 0.5V2.5M7 0.5V2.5"
              stroke="currentColor"
              strokeLinecap="round"
            />
            <path d="M0.5 4.5H9.5" stroke="currentColor" />
          </svg>
          <span>
            {lastScheduleTime
              ? format(
                  lastScheduleTime,
                  lastScheduleTime.getFullYear() === new Date().getFullYear()
                    ? "MMM d"
                    : "MMM d, yyyy",
                )
              : "No date"}
          </span>
        </button>
      }
    />
  );

  const isDone = isTask(item) && item.state === "done";
  const tintStyle = isDone ? undefined : projectTintStyle(project.color);
  const projectNode = (alwaysShowProject ||
    displayedUnderProjectId !== project.id) && (
    <button
      className="flex min-w-0 cursor-pointer items-center justify-end gap-1"
      title={project.title}
      onClick={handleOpenProject}
    >
      <ProjectIcon icon={project.icon} />
      <span className="truncate">{project.title}</span>
    </button>
  );

  return (
    <div className="relative">
      {closestEdge == "top" && <DropTaskIndicator direction="top" />}
      <div
        data-focusable-key={focusableItemKey}
        data-selectable
        data-copy-text={displayedTitle}
        data-ignore-drop={
          isTask(item) && item.state === "done" ? true : undefined
        }
        data-order-token={item.orderToken}
        tabIndex={0}
        className={clsx(
          `group/task relative rounded-lg whitespace-break-spaces [overflow-wrap:anywhere] text-sm ring-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent`,
          "[&[data-suppress-focus-visible=true]]:focus-visible:outline-none",
          // Strips over half the gap above and below, so a drag between cards
          // stays on a card instead of passing over the column.
          "before:absolute before:inset-x-0 before:-top-1 before:h-1 after:absolute after:inset-x-0 after:-bottom-1 after:h-1",
          (isDraggedWithSelection || isCut) && "opacity-40",
          isFocused || isSelected
            ? isTask(item) && item.state === "done"
              ? isOnTimeline
                ? "ring-ring outline-2 outline-dashed outline-done-panel-selected focus-visible:outline-dashed text-done-content"
                : "ring-2 ring-done-panel-selected text-done-content"
              : isOnTimeline
                ? "ring-ring outline-2 outline-dashed outline-accent focus-visible:outline-dashed text-content"
                : "ring-2 ring-accent text-content"
            : isTask(item) && item.state === "done"
              ? isOnTimeline
                ? "ring-done-ring outline-2 outline-dashed outline-done-panel-selected text-done-content hover:ring-ring-hover"
                : "ring-done-ring text-done-content hover:ring-ring-hover"
              : isOnTimeline
                ? "ring-ring outline-2 outline-dashed outline-content-tinted-2 text-content hover:ring-ring-hover"
                : "ring-ring text-content hover:ring-ring-hover",
        )}
        style={{}}
        onMouseDown={handleSelectionMouseDown}
        onClick={handleClick}
        onBlur={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          ) {
            return;
          }

          event.currentTarget.removeAttribute("data-suppress-focus-visible");
        }}
        onPointerDownCapture={suspendItemDragForInput}
        onPointerUpCapture={restoreItemDrag}
        onPointerCancelCapture={restoreItemDrag}
        onDoubleClick={(event) => {
          setTitleCaretOffset(viewTextOffset(event));
          useFocusStore.getState().editByKey(focusableItemKey);
        }}
        ref={ref}
      >
        {/* {!isSelfDragging && ( */}
        <>
          <div
            className={clsx(
              "pb-2 rounded-t-lg",

              isSelected
                ? "bg-accent/20"
                : isDone
                  ? "bg-done-panel"
                  : tintStyle
                    ? isFocused
                      ? "bg-project-tint-hover"
                      : "bg-project-tint hover:bg-project-tint-hover"
                    : isFocused
                      ? "bg-panel-hover"
                      : "bg-panel hover:bg-panel-hover",
            )}
            style={tintStyle}
          >
            <Sensitive id={item.id} sensitive={item.sensitive}>
              <ItemCover
                attachmentId={item.coverAttachmentId}
                muted={isTask(item) && item.state === "done"}
              />
            </Sensitive>
            <div className="absolute right-1.5 top-1.5 z-10 h-5">
              {(isTaskTemplate(item) ||
                isNote(item) ||
                (isTask(item) && item.templateId)) && (
                <div
                  className={taskFloatingIconGroupClassName({
                    isShifted: isFocused || isSelected || isActionsOpen,
                    isDone: isTask(item) && item.state === "done",
                  })}
                >
                  {isTaskTemplate(item) && <CircleDashed className="size-3" />}
                  {isNote(item) && <StickyNote className="size-3" />}
                  {isTask(item) && item.templateId && (
                    <RotateCw className="size-3" />
                  )}
                </div>
              )}
              <div className="absolute right-0 top-0">
                <TaskDropdownMenu
                  isFocused={isFocused || isSelected}
                  isOpen={isActionsOpen}
                  isDone={isTask(item) && item.state === "done"}
                  isTemplate={isTaskTemplate(item)}
                  canMarkDone={isTask(item)}
                  canScheduleTask={isTask(item)}
                  canResetSchedule={isTask(item) && !!lastScheduleTime}
                  canStashTask={
                    isTask(item) &&
                    item.state === "todo" &&
                    listItem.type !== stashEntryType
                  }
                  canUnstashTask={
                    isTask(item) && listItem.type === stashEntryType
                  }
                  canConvertToTemplate={isTask(item) && !item.templateId}
                  canConvertToNote={isTask(item)}
                  canConvertToTask={isNote(item)}
                  canAddChecklistItem={isTask(item) || isTaskTemplate(item)}
                  onOpenChange={setIsActionsOpen}
                  onMarkDone={handleTick}
                  onOpenPage={() => openItemPage(item)}
                  onMoveToProject={handleOpenMoveModal}
                  onStashTask={handleStashTask}
                  onUnstashTask={handleUnstashTask}
                  onChangeDate={handleOpenDatePickerAfterActionsClose}
                  onScheduleToday={handleScheduleToday}
                  onResetSchedule={handleResetSchedule}
                  siblingLabel={isNote(item) ? "note" : "task"}
                  selectionCount={selectionCount}
                  onAddTaskAfter={handleAddTaskAfter}
                  onAddTaskBefore={handleAddTaskBefore}
                  onConvertToTemplate={handleConvertToTemplate}
                  onConvertToNote={handleConvertToNote}
                  onConvertToTask={handleConvertToTask}
                  isSensitive={!!item.sensitive}
                  onToggleSensitive={handleToggleSensitive}
                  onAddChecklistItem={handleAddChecklistItem}
                  onMoveUp={handleMoveUp}
                  onMoveDown={handleMoveDown}
                  onMoveLeft={handleMoveLeft}
                  onMoveRight={handleMoveRight}
                  onDelete={handleDelete}
                  onShortcutKeyDown={handleActionsShortcutKeyDown}
                  onCloseAutoFocus={focusTaskOnOverlayCloseAutoFocus}
                  {...(isSelected && {
                    ...selectionMenuHandlers,
                    canMarkDone: true,
                    canScheduleTask: true,
                    canResetSchedule: true,
                    canStashTask: true,
                  })}
                />
                {(isSelected || isSelectionDatePickerOpen) && (
                  <SelectionDatePicker
                    open={isSelectionDatePickerOpen}
                    onOpenChange={setIsSelectionDatePickerOpen}
                    onSelectDate={(day) => void selection.schedule(day)}
                    onClearDate={() => void selection.unschedule()}
                    onCloseAutoFocus={focusTaskOnOverlayCloseAutoFocus}
                    anchor={
                      <span
                        className="absolute right-0 top-0 h-5 w-5 opacity-0 pointer-events-none"
                        aria-hidden="true"
                      />
                    }
                  />
                )}
                {isTask(item) && !displayLastScheduleTime && (
                  <TaskDatePicker
                    taskId={taskId}
                    currentDate={lastScheduleTime}
                    open={isDatePickerOpen}
                    onOpenChange={setIsDatePickerOpen}
                    onCloseAutoFocus={focusTaskOnOverlayCloseAutoFocus}
                    anchor={
                      <span
                        className="absolute right-0 top-0 h-5 w-5 opacity-0 pointer-events-none"
                        aria-hidden="true"
                      />
                    }
                  />
                )}
                {isTaskTemplate(item) && (
                  <TemplateTimePicker
                    template={item}
                    open={isDatePickerOpen}
                    onOpenChange={setIsDatePickerOpen}
                    onCloseAutoFocus={focusTaskOnOverlayCloseAutoFocus}
                    anchor={
                      <span
                        className="absolute right-0 top-0 h-5 w-5 opacity-0 pointer-events-none"
                        aria-hidden="true"
                      />
                    }
                  />
                )}
                {isRepeatModalOpen && (
                  <RepeatModal
                    onConfirm={handleConvertToTemplateConfirm}
                    onCancel={handleConvertToTemplateCancel}
                  />
                )}
              </div>
            </div>
            <div
              className={clsx(
                "flex items-start gap-1.5 rounded-t-lg px-2 pt-2 font-medium pr-6",
              )}
            >
              {isTask(item) && (
                <div className="flex justify-end">
                  <CheckboxComp
                    checked={item.state === "done"}
                    taskId={item.id}
                    onChange={toggleTask}
                  />
                </div>
              )}
              {isEditing ? (
                <div
                  className={cn(
                    "min-h-5 w-full",
                    isTask(item) && item.state === "done" && "line-through",
                  )}
                >
                  <RichTextEditor
                    ref={titleEditorRef}
                    kind="title"
                    doc={titleDoc}
                    text={displayedTitle}
                    onSave={saveTitleDoc}
                    onExit={handleTitleExit}
                    onFocus={handleTitleFocus}
                    onBlur={handleTitleBlur}
                    required
                    autoFocus
                    caretOffset={titleCaretOffset}
                    ariaLabel="Edit task title"
                    attachFiles={attachTitleFiles}
                  />
                </div>
              ) : (
                <Sensitive
                  id={item.id}
                  sensitive={item.sensitive}
                  className={cn("min-h-5 cursor-default", {
                    "line-through": isTask(item) && item.state === "done",
                  })}
                >
                  <RichTextView text={displayedTitle} />
                </Sensitive>
              )}
            </div>
            {(isTask(item) || isTaskTemplate(item)) && (
              <Sensitive id={item.id} sensitive={item.sensitive}>
                <ChecklistItems
                  hasChecklistItems={hasCheclistItems}
                  parent={item}
                  visible={isFocused || isEditing}
                  focusableItemKey={focusableItemKey}
                  editTrigger="doubleClick"
                  onItemsRemoved={handleChecklistItemsRemoved}
                />
              </Sensitive>
            )}
          </div>
          <div
            className={cn(
              "text-sm px-2 py-1.5 text-xs rounded-b-lg",
              hasCenteredFooter
                ? "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1"
                : "flex items-center justify-between",
              isTask(item) && item.state === "done"
                ? "bg-done-panel-tinted text-done-content"
                : (isTask(item) || isTaskTemplate(item)) &&
                    item.nature === "red"
                  ? "bg-nature-red text-nature-red-content"
                  : (isTask(item) || isTaskTemplate(item)) &&
                      item.nature === "green"
                    ? "bg-nature-green text-nature-green-content"
                    : tintStyle
                      ? "bg-project-tint-footer text-content-tinted"
                      : "bg-panel-tinted text-content-tinted",
            )}
            style={tintStyle}
          >
            <div className="truncate" title={section.title}>
              {section.title}
            </div>

            {hasCenteredFooter ? (
              <>
                <div className="flex items-center justify-center gap-1 whitespace-nowrap">
                  {centerScheduleDate && datePickerNode}
                  {centerScheduleDate && datePickerNode && timeLabelNode && (
                    // The date button's hover padding already spaces the
                    // dot on the left; pull it in and match on the right.
                    <span className="-ml-1 mr-0.5">·</span>
                  )}
                  {timeLabelNode}
                </div>
                <div className="flex min-w-0 items-center justify-end gap-1.5">
                  {!centerScheduleDate && datePickerNode}
                  {projectNode}
                </div>
              </>
            ) : (
              <>
                {datePickerNode}
                {projectNode}
              </>
            )}
          </div>
        </>
        {/* )} */}
      </div>
      {closestEdge == "bottom" && <DropTaskIndicator direction="bottom" />}

      {/* {!isSelfDragging && closestEdge == "bottom" && <DropTaskIndicator />} */}

      {isMoveModalOpen && (
        <MoveModal
          setIsOpen={setIsMoveModalOpen}
          handleMove={handleMove}
          exceptProjectId={isMovingSelection ? undefined : project.id}
        />
      )}
    </div>
  );
};

// TODO: rename to project item
// TODO: think about to remove listItem
export const TaskComp = ({
  taskId,
  listItemId,
  listItemType,
  displayedUnderProjectId,
  alwaysShowProject,
  newTaskParams,
  displayLastScheduleTime,
  centerScheduleDate,
}: {
  taskId: string;
  listItemId: string;
  listItemType: ListItemType;
  displayedUnderProjectId?: string;
  alwaysShowProject?: boolean;
  newTaskParams?: Partial<Task>;
  displayLastScheduleTime?: boolean;
  centerScheduleDate?: boolean;
}) => {
  const { data: item } = useAsyncSelector({
    selector: projectSectionItemByIdOrDefault,
    args: { id: taskId },
  });
  const { data: section } = useAsyncSelector({
    selector: projectSectionByIdOrDefault,
    args: { id: item?.projectSectionId ?? "" },
    enabled: !!item,
  });
  const { data: listItem } = useAsyncSelector({
    selector: listItemByIdOrDefault,
    args: { id: listItemId, modelType: listItemType },
  });
  const { data: project } = useAsyncSelector({
    selector: projectOfProjectSectionOrDefault,
    args: { projectSectionId: item?.projectSectionId ?? "" },
    enabled: !!item,
  });
  const { data: lastScheduleTime } = useAsyncSelector({
    selector: dailyEntryDateOfTask,
    args: { taskId: taskId },
  });
  const { data: dailyEntry, status: scheduleStatus } = useAsyncSelector({
    selector: dailyEntryByTaskId,
    args: { taskId },
  });

  if (
    !item ||
    !section ||
    !listItem ||
    !project ||
    scheduleStatus !== "success"
  )
    return null;

  return (
    <PreloadedTaskComp
      item={item}
      section={section}
      listItem={listItem}
      project={project}
      lastScheduleTime={lastScheduleTime}
      scheduledTime={dailyEntry?.time ?? null}
      dailyListId={dailyEntry?.dailyListId}
      displayedUnderProjectId={displayedUnderProjectId}
      alwaysShowProject={alwaysShowProject}
      newTaskParams={newTaskParams}
      displayLastScheduleTime={displayLastScheduleTime}
      centerScheduleDate={centerScheduleDate}
      hasCheclistItems={undefined}
    />
  );
};
