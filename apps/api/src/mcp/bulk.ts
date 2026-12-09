import { v, type ActionGenerator } from "@will-be-done/hyperdb";
import {
  addToStash,
  createItem,
  createProject,
  createProjectSection,
  createTaskInSection,
  dailyEntryByTaskId,
  dailyListById,
  deleteProjectSections,
  inboxProjectSectionId,
  projectSectionById,
  projectSectionItems,
  projectSectionsByProjectId,
  removeFromDailyList,
  removeFromStash,
  scheduleTask,
  setDailyEntryTime,
  stashEntryByTaskId,
  syncItemRichText,
  taskById,
  taskType,
  trashTasks,
  updateTask,
  type Task,
} from "@will-be-done/slices/space";
import { generateJitteredKeyBetween } from "fractional-indexing-jittered";
import { action } from "../builders";
import { BadRequestError } from "../services/errors";
import { replaceTask } from "../services/tasks";

// Each tool dispatches one action for its whole batch, so a failing entry
// rolls back every entry before it.
export class BatchEntryError extends BadRequestError {
  constructor(index: number, message: string) {
    super(`Nothing was applied. Entry #${index + 1}: ${message}`);
  }
}

type Nature = "red" | "green" | "unknown";

export interface NewTask {
  title: string;
  content?: string;
  nature?: Nature;
  durationMinutes?: number;
  sectionId?: string;
  date?: string;
  time?: string;
  stash?: boolean;
  checklist?: string[];
}

export interface TaskUpdate {
  id: string;
  title?: string;
  content?: string | null;
  state?: "todo" | "done";
  nature?: Nature | null;
  durationMinutes?: number | null;
}

export interface ScheduleChange {
  id: string;
  date?: string | null;
  time?: string | null;
  stash?: boolean;
}

export interface TaskMove {
  id: string;
  sectionId: string;
}

export interface NewProject {
  title: string;
  icon?: string;
  sections?: { title: string; tasks?: Omit<NewTask, "sectionId">[] }[];
}

function* requireTask(index: number, id: string): ActionGenerator<Task> {
  const task = yield* taskById({ id });
  if (!task) throw new BatchEntryError(index, `task ${id} not found`);
  return task;
}

function* createOneTask(index: number, draft: NewTask): ActionGenerator<Task> {
  const sectionId = draft.sectionId ?? (yield* inboxProjectSectionId({}));
  if (!(yield* projectSectionById({ id: sectionId }))) {
    throw new BatchEntryError(index, `section ${sectionId} not found`);
  }
  if (draft.time !== undefined && draft.date === undefined) {
    throw new BatchEntryError(index, "time needs a date");
  }

  const task = yield* createTaskInSection({
    projectSectionId: sectionId,
    position: "append",
    taskAttrs: {
      title: draft.title,
      ...(draft.content === undefined ? {} : { content: draft.content }),
      ...(draft.nature === undefined ? {} : { nature: draft.nature }),
      ...(draft.durationMinutes === undefined
        ? {}
        : { durationMinutes: draft.durationMinutes }),
    },
  });
  if (draft.stash) yield* addToStash({ taskId: task.id, position: "append" });
  if (draft.date !== undefined) {
    yield* scheduleTask({
      taskId: task.id,
      date: draft.date,
      position: "append",
      ...(draft.time === undefined ? {} : { time: draft.time }),
    });
  }
  for (const content of draft.checklist ?? []) {
    yield* createItem({
      item: { parentType: taskType, parentId: task.id, content },
    });
  }
  return task;
}

export const createTasks = action({
  name: "mcpCreateTasks",
  args: { tasks: v.array(v.pass<NewTask>()) },
  handler: function* ({ tasks }): ActionGenerator<string[]> {
    const ids: string[] = [];
    for (const [index, draft] of tasks.entries()) {
      ids.push((yield* createOneTask(index, draft)).id);
    }
    return ids;
  },
});

export const updateTasks = action({
  name: "mcpUpdateTasks",
  args: { updates: v.array(v.pass<TaskUpdate>()) },
  handler: function* ({ updates }): ActionGenerator<void> {
    for (const [index, update] of updates.entries()) {
      const current = yield* requireTask(index, update.id);
      const proposed: Task = {
        ...current,
        ...(update.title === undefined ? {} : { title: update.title }),
        ...(typeof update.content === "string"
          ? { content: update.content }
          : {}),
        ...(typeof update.nature === "string" ? { nature: update.nature } : {}),
        ...(update.durationMinutes === undefined
          ? {}
          : { durationMinutes: update.durationMinutes }),
        ...(update.state === undefined || update.state === current.state
          ? {}
          : { state: update.state, lastToggledAt: Date.now() }),
      };
      if (update.content === null) delete proposed.content;
      if (update.nature === null) delete proposed.nature;
      yield* replaceTask({ task: syncItemRichText(current, proposed) });
    }
  },
});

export const changeSchedules = action({
  name: "mcpChangeSchedules",
  args: { changes: v.array(v.pass<ScheduleChange>()) },
  handler: function* ({ changes }): ActionGenerator<void> {
    for (const [index, change] of changes.entries()) {
      const task = yield* requireTask(index, change.id);
      if (
        change.date === undefined &&
        change.time === undefined &&
        change.stash === undefined
      ) {
        throw new BatchEntryError(index, "pass date, time or stash");
      }

      if (change.date === null) {
        if (change.time) {
          throw new BatchEntryError(index, "time needs a date");
        }
        yield* removeFromDailyList({ taskId: task.id });
      } else if (change.date !== undefined) {
        const entry = yield* dailyEntryByTaskId({ taskId: task.id });
        const currentList = entry
          ? yield* dailyListById({ id: entry.dailyListId })
          : undefined;
        if (currentList?.date === change.date) {
          if (change.time !== undefined) {
            yield* setDailyEntryTime({ taskId: task.id, time: change.time });
          }
        } else {
          yield* scheduleTask({
            taskId: task.id,
            date: change.date,
            position: "append",
            ...(change.time === undefined ? {} : { time: change.time }),
          });
        }
      } else if (change.time !== undefined) {
        if (!(yield* dailyEntryByTaskId({ taskId: task.id }))) {
          throw new BatchEntryError(
            index,
            "task is not scheduled; pass a date with the time",
          );
        }
        yield* setDailyEntryTime({ taskId: task.id, time: change.time });
      }

      if (change.stash === true) {
        if (task.state === "done") {
          throw new BatchEntryError(index, "completed tasks cannot be stashed");
        }
        if (!(yield* stashEntryByTaskId({ taskId: task.id }))) {
          yield* addToStash({ taskId: task.id, position: "append" });
        }
      } else if (change.stash === false) {
        yield* removeFromStash({ taskId: task.id });
      }
    }
  },
});

export const moveTasks = action({
  name: "mcpMoveTasks",
  args: { moves: v.array(v.pass<TaskMove>()) },
  handler: function* ({ moves }): ActionGenerator<void> {
    for (const [index, move] of moves.entries()) {
      const task = yield* requireTask(index, move.id);
      if (task.state === "done") {
        throw new BatchEntryError(index, "completed tasks cannot be moved");
      }
      if (!(yield* projectSectionById({ id: move.sectionId }))) {
        throw new BatchEntryError(index, `section ${move.sectionId} not found`);
      }
      const last = (yield* projectSectionItems({
        projectSectionId: move.sectionId,
      }))
        .filter((item) => item.id !== task.id)
        .at(-1);
      yield* updateTask({
        id: task.id,
        task: {
          projectSectionId: move.sectionId,
          orderToken: generateJitteredKeyBetween(
            last?.orderToken ?? null,
            null,
          ),
        },
      });
    }
  },
});

export const deleteTasks = action({
  name: "mcpDeleteTasks",
  args: { ids: v.array(v.string()) },
  handler: function* ({ ids }): ActionGenerator<void> {
    for (const [index, id] of ids.entries()) yield* requireTask(index, id);
    yield* trashTasks({ ids });
  },
});

export const createProjectWithTasks = action({
  name: "mcpCreateProject",
  args: { project: v.pass<NewProject>() },
  handler: function* ({
    project: draft,
  }): ActionGenerator<{ projectId: string; taskIds: string[] }> {
    const project = yield* createProject({
      project: { title: draft.title, icon: draft.icon ?? "" },
      position: "append",
    });
    if (!draft.sections?.length) return { projectId: project.id, taskIds: [] };

    // Given sections replace the default ones of a new project.
    const defaults = yield* projectSectionsByProjectId({
      projectId: project.id,
    });
    yield* deleteProjectSections({ ids: defaults.map((s) => s.id) });

    const taskIds: string[] = [];
    let index = 0;
    for (const sectionDraft of draft.sections) {
      const section = yield* createProjectSection({
        sectionDraft: { projectId: project.id, title: sectionDraft.title },
        position: "append",
      });
      for (const task of sectionDraft.tasks ?? []) {
        taskIds.push(
          (yield* createOneTask(index++, { ...task, sectionId: section.id }))
            .id,
        );
      }
    }
    return { projectId: project.id, taskIds };
  },
});
