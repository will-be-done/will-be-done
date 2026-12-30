import { useEffect, useRef } from "react";
import { richTextMarkdownToPlainText } from "@will-be-done/slices/common";
import { dropTargetForElements } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { useSelectAsync } from "@will-be-done/hyperdb/react";
import {
  type Task,
  projectsOfProjectSections,
  taskById,
} from "@will-be-done/slices/space";
import { isModelDNDData } from "@/lib/dnd/models";
import type { FocusKey } from "@/store/focusSlice.ts";
import { type CalendarEvent, blockMinutes } from "./calendarModel";
import {
  type CalendarDrag,
  type DragCommit,
  commitCalendarDrag,
  findTarget,
  useCalendarDrag,
} from "./calendarDrag";

// Task, DailyEntry and StashEntry drags all carry the dragged task.
const draggedTaskId = (data: unknown) =>
  isModelDNDData(data) && "task" in data ? data.task.id : null;

type DraggedTask = { task: Task; projectColor: string | null };

const toEvent = (
  taskId: string,
  dragged: DraggedTask | undefined,
): CalendarEvent => {
  const task = dragged?.task;
  return {
    key: `external-${taskId}`,
    taskId,
    focusKey: "" as FocusKey,
    // Never equal to a calendar date, so any drop schedules the task.
    date: "",
    title: richTextMarkdownToPlainText(task?.title ?? "", "title"),
    ...(task?.sensitive ? { sensitiveId: task.id } : {}),
    nature: task?.nature,
    projectColor: dragged?.projectColor ?? null,
    time: null,
    durationMinutes: task?.durationMinutes ?? null,
    isDone: task?.state === "done",
    isProjected: false,
    templateId: null,
  };
};

// Lets tasks dragged from elsewhere in the app (the projects view) be dropped
// anywhere inside the element; the cell under the pointer decides the
// date and time, exactly like a drag started on the calendar.
export function useExternalTaskDrop(
  ref: React.RefObject<HTMLElement | null>,
  commit: DragCommit,
) {
  const select = useSelectAsync();
  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  }, [commit]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    // Title, duration and color load once per drag and are dropped when it
    // leaves, so the next drag sees edits made meanwhile; the preview fills
    // in when ready.
    const tasks = new Map<string, DraggedTask | undefined>();
    const load = (taskId: string) => {
      if (tasks.has(taskId)) return;
      tasks.set(taskId, undefined);
      void (async () => {
        const task = await select({ selector: taskById, args: { id: taskId } });
        if (!task) return;
        const projects = await select({
          selector: projectsOfProjectSections,
          args: { projectSectionIds: [task.projectSectionId] },
        });
        tasks.set(taskId, {
          task,
          projectColor: projects[task.projectSectionId]?.color ?? null,
        });
      })();
    };

    const dragAt = (
      taskId: string,
      input: { clientX: number; clientY: number },
    ): CalendarDrag => {
      const event = toEvent(taskId, tasks.get(taskId));
      const drag: CalendarDrag = {
        event,
        mode: "move",
        x: input.clientX,
        y: input.clientY,
        target: null,
        durationMinutes: blockMinutes(event),
        isNative: true,
      };
      drag.target = findTarget(drag, input.clientX, input.clientY, 0);
      return drag;
    };

    const clear = () => useCalendarDrag.setState({ drag: null });

    return dropTargetForElements({
      element,
      canDrop: ({ source }) => draggedTaskId(source.data) !== null,
      onDragStart: ({ source }) => load(draggedTaskId(source.data)!),
      onDragEnter: ({ source }) => load(draggedTaskId(source.data)!),
      onDrag: ({ source, location }) => {
        useCalendarDrag.setState({
          drag: dragAt(draggedTaskId(source.data)!, location.current.input),
        });
      },
      onDragLeave: ({ source }) => {
        tasks.delete(draggedTaskId(source.data)!);
        clear();
      },
      onDrop: ({ source, location }) => {
        const taskId = draggedTaskId(source.data)!;
        commitCalendarDrag(
          dragAt(taskId, location.current.input),
          commitRef.current,
        );
        tasks.delete(taskId);
      },
    });
  }, [ref, select]);
}
