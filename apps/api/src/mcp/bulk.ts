import { selectFrom, v, type ActionGenerator } from "@will-be-done/hyperdb";
import {
  addToStash,
  attachmentParentExists,
  commentById,
  createComment,
  createItem,
  createProject,
  createProjectFolder,
  createProjectSection,
  createTaskInSection,
  dailyEntryByTaskId,
  dailyListById,
  deleteProjectFolders,
  deleteProjects as deleteProjectRows,
  deleteProjectSections,
  deleteComments as deleteCommentRows,
  EmptyCommentError,
  inboxProjectSectionId,
  moveProjectTreeNode,
  noteType,
  notesTable,
  projectById,
  projectFolderById,
  projectSectionsByProjectIds,
  projectSectionById,
  projectSectionsByProjectId,
  removeFromDailyList,
  removeFromStash,
  scheduleTask,
  setDailyEntryTime,
  stashEntryByTaskId,
  syncItemRichText,
  taskById,
  tasksTable,
  taskTemplatesTable,
  taskTemplateType,
  taskType,
  trashNotes,
  trashTasks,
  updateProject,
  updateComment,
  updateProjectFolder,
  updateTask,
  type Comment,
  type Task,
} from "@will-be-done/slices/space";
import { generateJitteredKeyBetween } from "fractional-indexing-jittered";
import { action } from "../builders";
import { BadRequestError } from "../services/errors";
import { replaceTask } from "../services/tasks";

// Each tool dispatches one action for its whole batch, so a failing entry
// rolls back every entry before it.
// An entry is its index in the batch, or a path such as "project #2, section
// #1, task #3" inside a nested create.
type Entry = number | string;

export class BatchEntryError extends BadRequestError {
  constructor(entry: Entry, message: string) {
    super(
      `Nothing was applied. ${typeof entry === "number" ? `Entry #${entry + 1}` : entry}: ${message}`,
    );
  }
}

type Nature = "red" | "green" | "unknown";

export interface NewTask {
  title: string;
  content?: string;
  nature?: Nature;
  sensitive?: boolean;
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
  sensitive?: boolean;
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
  // A folder or project to nest under; the top level when absent.
  parentId?: string;
  sections?: { title: string; tasks?: Omit<NewTask, "sectionId">[] }[];
}

export interface NewFolder {
  title: string;
  parentId?: string;
  projects?: Omit<NewProject, "parentId">[];
}

export interface ProjectUpdate {
  id: string;
  title?: string;
  icon?: string;
  // null moves to the top level.
  parentId?: string | null;
}

export interface FolderUpdate {
  id: string;
  title?: string;
  parentId?: string | null;
}

export interface NewComment {
  itemId: string;
  text: string;
  replyToId?: string;
}

export interface CommentUpdate {
  id: string;
  text: string;
}

function* requireTask(index: number, id: string): ActionGenerator<Task> {
  const task = yield* taskById({ id });
  if (!task) throw new BatchEntryError(index, `task ${id} not found`);
  return task;
}

function* createOneTask(index: Entry, draft: NewTask): ActionGenerator<Task> {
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
      ...(draft.sensitive === undefined ? {} : { sensitive: draft.sensitive }),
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
        ...(update.sensitive === undefined
          ? {}
          : { sensitive: update.sensitive }),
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

// The section's last item without reading the section: the last two rows of
// each item table, in case one of them is the task being moved.
function* lastOrderTokenOfSection(sectionId: string, movingId: string) {
  const lastOf = <T extends { id: string; orderToken: string }>(rows: T[]) =>
    rows.find((row) => row.id !== movingId)?.orderToken;
  const tokens = [
    lastOf(
      yield* selectFrom(tasksTable, "byProjectSectionIdOrderStates")
        .where((q) => q.eq("projectSectionId", sectionId).eq("state", "todo"))
        .order("desc")
        .limit(2),
    ),
    lastOf(
      yield* selectFrom(taskTemplatesTable, "byProjectSectionIdOrderStates")
        .where((q) => q.eq("projectSectionId", sectionId))
        .order("desc")
        .limit(2),
    ),
    lastOf(
      yield* selectFrom(notesTable, "byProjectSectionIdOrder")
        .where((q) => q.eq("projectSectionId", sectionId))
        .order("desc")
        .limit(2),
    ),
  ].filter((token) => token !== undefined);
  return tokens.length === 0
    ? null
    : tokens.reduce((max, token) => (token > max ? token : max));
}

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
      yield* updateTask({
        id: task.id,
        task: {
          projectSectionId: move.sectionId,
          orderToken: generateJitteredKeyBetween(
            yield* lastOrderTokenOfSection(move.sectionId, task.id),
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

// Folders and projects both hold children in the sidebar tree; the inbox
// stays out of it.
function* requireTreeParent(index: Entry, parentId: string) {
  const project = yield* projectById({ id: parentId });
  if (project && !project.isInbox) return;
  if (yield* projectFolderById({ id: parentId })) return;
  throw new BatchEntryError(index, `folder or project ${parentId} not found`);
}

// Moved items go first under their new parent, as new ones do in the app.
function* moveInTree(index: number, id: string, parentId: string | null) {
  if (parentId !== null) yield* requireTreeParent(index, parentId);
  try {
    yield* moveProjectTreeNode({
      id,
      placement: { parentId, position: "first" },
    });
  } catch (error) {
    throw new BatchEntryError(
      index,
      error instanceof Error ? error.message : String(error),
    );
  }
}

function* createOneProject(
  index: Entry,
  draft: NewProject,
  position: "prepend" | "append",
): ActionGenerator<string> {
  if (draft.parentId !== undefined) {
    yield* requireTreeParent(index, draft.parentId);
  }
  const project = yield* createProject({
    project: {
      title: draft.title,
      icon: draft.icon ?? "",
      parentId: draft.parentId ?? null,
    },
    position,
  });
  if (!draft.sections?.length) return project.id;

  // Given sections replace the default ones of a new project.
  const defaults = yield* projectSectionsByProjectId({
    projectId: project.id,
  });
  yield* deleteProjectSections({ ids: defaults.map((s) => s.id) });

  const prefix = typeof index === "number" ? "" : `${index}, `;
  for (const [sectionIndex, sectionDraft] of draft.sections.entries()) {
    const section = yield* createProjectSection({
      sectionDraft: { projectId: project.id, title: sectionDraft.title },
      position: "append",
    });
    for (const [taskIndex, task] of (sectionDraft.tasks ?? []).entries()) {
      yield* createOneTask(
        `${prefix}section #${sectionIndex + 1}, task #${taskIndex + 1}`,
        { ...task, sectionId: section.id },
      );
    }
  }
  return project.id;
}

export const createProjectWithTasks = action({
  name: "mcpCreateProject",
  args: { project: v.pass<NewProject>() },
  handler: function* ({ project }): ActionGenerator<string> {
    return yield* createOneProject(0, project, "prepend");
  },
});

export const createFolderWithProjects = action({
  name: "mcpCreateFolder",
  args: { folder: v.pass<NewFolder>() },
  handler: function* ({ folder: draft }): ActionGenerator<string> {
    if (draft.parentId !== undefined) {
      yield* requireTreeParent(0, draft.parentId);
    }
    const folder = yield* createProjectFolder({
      folder: { title: draft.title, parentId: draft.parentId ?? null },
      position: "first",
    });
    // Appended, so the projects keep the order they were given in.
    for (const [index, project] of (draft.projects ?? []).entries()) {
      yield* createOneProject(
        `project #${index + 1}`,
        { ...project, parentId: folder.id },
        "append",
      );
    }
    return folder.id;
  },
});

export const updateProjects = action({
  name: "mcpUpdateProjects",
  args: { updates: v.array(v.pass<ProjectUpdate>()) },
  handler: function* ({ updates }): ActionGenerator<void> {
    for (const [index, update] of updates.entries()) {
      const project = yield* projectById({ id: update.id });
      if (!project) {
        throw new BatchEntryError(index, `project ${update.id} not found`);
      }
      if (
        update.title === undefined &&
        update.icon === undefined &&
        update.parentId === undefined
      ) {
        throw new BatchEntryError(index, "nothing to change");
      }
      if (project.isInbox && update.parentId !== undefined) {
        throw new BatchEntryError(index, "the inbox cannot be moved");
      }
      if (update.title !== undefined || update.icon !== undefined) {
        yield* updateProject({
          id: project.id,
          project: {
            ...(update.title === undefined ? {} : { title: update.title }),
            ...(update.icon === undefined ? {} : { icon: update.icon }),
          },
        });
      }
      if (update.parentId !== undefined) {
        yield* moveInTree(index, project.id, update.parentId);
      }
    }
  },
});

export const updateFolders = action({
  name: "mcpUpdateFolders",
  args: { updates: v.array(v.pass<FolderUpdate>()) },
  handler: function* ({ updates }): ActionGenerator<void> {
    for (const [index, update] of updates.entries()) {
      const folder = yield* projectFolderById({ id: update.id });
      if (!folder) {
        throw new BatchEntryError(index, `folder ${update.id} not found`);
      }
      if (update.title === undefined && update.parentId === undefined) {
        throw new BatchEntryError(index, "nothing to change");
      }
      if (update.title !== undefined) {
        yield* updateProjectFolder({
          id: folder.id,
          folder: { title: update.title },
        });
      }
      if (update.parentId !== undefined) {
        yield* moveInTree(index, folder.id, update.parentId);
      }
    }
  },
});

// Tasks and notes go to the trash first so the user can restore them (into
// the inbox); templates can't be trashed, so a project holding one is refused.
export const deleteProjects = action({
  name: "mcpDeleteProjects",
  args: { ids: v.array(v.string()) },
  handler: function* ({ ids }): ActionGenerator<void> {
    for (const [index, id] of ids.entries()) {
      const project = yield* projectById({ id });
      if (!project) throw new BatchEntryError(index, `project ${id} not found`);
      if (project.isInbox) {
        throw new BatchEntryError(index, "the inbox cannot be deleted");
      }
      const sections = yield* projectSectionsByProjectIds({
        projectIds: [id],
      });
      const taskIds: string[] = [];
      const noteIds: string[] = [];
      for (const section of sections) {
        const template = yield* selectFrom(
          taskTemplatesTable,
          "byProjectSectionIdOrderStates",
        )
          .where((q) => q.eq("projectSectionId", section.id))
          .first();
        if (template) {
          throw new BatchEntryError(
            index,
            `project "${project.title}" has recurring templates; delete or move them in the app first`,
          );
        }
        const tasks = yield* selectFrom(
          tasksTable,
          "byProjectSectionIdOrderStates",
        ).where((q) => q.eq("projectSectionId", section.id));
        taskIds.push(...tasks.map((task) => task.id));
        const notes = yield* selectFrom(
          notesTable,
          "byProjectSectionIdOrder",
        ).where((q) => q.eq("projectSectionId", section.id));
        noteIds.push(...notes.map((note) => note.id));
      }
      yield* trashTasks({ ids: taskIds });
      yield* trashNotes({ ids: noteIds });
    }
    yield* deleteProjectRows({ ids });
  },
});

// Children move up into the folder's place, as in the app.
export const deleteFolders = action({
  name: "mcpDeleteFolders",
  args: { ids: v.array(v.string()) },
  handler: function* ({ ids }): ActionGenerator<void> {
    for (const [index, id] of ids.entries()) {
      if (!(yield* projectFolderById({ id }))) {
        throw new BatchEntryError(index, `folder ${id} not found`);
      }
    }
    yield* deleteProjectFolders({ ids });
  },
});

// MCP reaches tasks, templates and notes; mindmap topics are not exposed.
function* commentParentOf(index: number, itemId: string) {
  for (const parentType of [taskType, taskTemplateType, noteType] as const) {
    const parent = { parentType, parentId: itemId };
    if (yield* attachmentParentExists(parent)) return parent;
  }
  throw new BatchEntryError(index, `item ${itemId} not found`);
}

function* requireComment(index: number, id: string): ActionGenerator<Comment> {
  const comment = yield* commentById({ id });
  if (!comment) throw new BatchEntryError(index, `comment ${id} not found`);
  return comment;
}

function* rejectEmptyComment<T>(
  index: number,
  write: ActionGenerator<T>,
): ActionGenerator<T> {
  try {
    return yield* write;
  } catch (error) {
    if (error instanceof EmptyCommentError) {
      throw new BatchEntryError(index, "comment text is empty");
    }
    throw error;
  }
}

export const addComments = action({
  name: "mcpAddComments",
  args: { comments: v.array(v.pass<NewComment>()) },
  handler: function* ({ comments }): ActionGenerator<Comment[]> {
    const created: Comment[] = [];
    for (const [index, draft] of comments.entries()) {
      const parent = yield* commentParentOf(index, draft.itemId);
      if (draft.replyToId !== undefined) {
        const target = yield* requireComment(index, draft.replyToId);
        if (target.parentId !== parent.parentId) {
          throw new BatchEntryError(
            index,
            `comment ${draft.replyToId} is on another item`,
          );
        }
      }
      created.push(
        yield* rejectEmptyComment(
          index,
          createComment({
            ...parent,
            content: draft.text,
            ...(draft.replyToId === undefined
              ? {}
              : { replyToId: draft.replyToId }),
          }),
        ),
      );
    }
    return created;
  },
});

export const updateComments = action({
  name: "mcpUpdateComments",
  args: { updates: v.array(v.pass<CommentUpdate>()) },
  handler: function* ({ updates }): ActionGenerator<Comment[]> {
    const updated: Comment[] = [];
    for (const [index, update] of updates.entries()) {
      yield* requireComment(index, update.id);
      updated.push(
        yield* rejectEmptyComment(
          index,
          updateComment({ id: update.id, comment: { content: update.text } }),
        ),
      );
    }
    return updated;
  },
});

export const deleteComments = action({
  name: "mcpDeleteComments",
  args: { ids: v.array(v.string()) },
  handler: function* ({ ids }): ActionGenerator<void> {
    for (const [index, id] of ids.entries()) yield* requireComment(index, id);
    yield* deleteCommentRows({ ids });
  },
});
