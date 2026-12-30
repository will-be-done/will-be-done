import { selectFrom, v, type ActionGenerator } from "@will-be-done/hyperdb";
import {
  addToStash,
  attachmentParentExists,
  checklistItemById,
  convertNoteToTask,
  convertTaskToNote,
  createNoteInSection,
  createTaskFromTemplate,
  createTaskTemplate,
  createTaskTemplateFromTask,
  commentById,
  createComment,
  createItem,
  createMindmap,
  createMindmapNode,
  createProject,
  createProjectFolder,
  createProjectSection,
  createTaskInSection,
  dailyEntriesTable,
  dailyEntryByTaskId,
  dailyListById,
  deleteMindmap,
  deleteMindmapNodes,
  deleteProjectFolders,
  deleteTemplates,
  deleteProjects as deleteProjectRows,
  deleteProjectSections,
  deleteComments as deleteCommentRows,
  deleteItems as deleteChecklistRows,
  EmptyCommentError,
  inboxProjectSectionId,
  isMindmapRoot,
  mindmapNodeOrRootById,
  mindmapNodeType,
  moveMindmapNodes,
  moveProjectTreeNode,
  noteById,
  noteType,
  notesTable,
  projectById,
  projectFolderById,
  projectSectionById,
  projectSectionsByProjectId,
  removeFromDailyList,
  removeFromStash,
  restoreTrashedTasks,
  scheduleTask,
  setChecklistItemState,
  setDailyEntryTime,
  stashEntriesTable,
  stashEntryByTaskId,
  syncItemRichText,
  taskById,
  tasksTable,
  taskTemplateById,
  taskTemplatesTable,
  taskTemplateType,
  taskType,
  trashedTasksTable,
  trashNotes,
  trashTasks,
  updateProject,
  updateComment,
  updateDailyEntry,
  updateStashEntry,
  updateItem,
  updateMindmap,
  updateMindmapNode,
  updateNote,
  updateProjectFolder,
  updateProjectSection,
  updateTask,
  updateTemplate,
  type Comment,
  type MindmapPlacement,
  type Note,
  type ProjectColor,
  type ProjectSection,
  type Task,
  type TaskTemplate,
} from "@will-be-done/slices/space";
import { generateJitteredKeyBetween } from "fractional-indexing-jittered";
import { action } from "../builders";
import { BadRequestError } from "../services/errors";
import { replaceTaskTemplate } from "../services/taskTemplates";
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

export interface ItemMove {
  id: string;
  sectionId: string;
}

export interface NewProject {
  title: string;
  icon?: string;
  color?: ProjectColor;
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
  // null clears it.
  color?: ProjectColor | null;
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

type FoundItem =
  | { kind: "task"; task: Task }
  | { kind: "note"; note: Note }
  | { kind: "template"; template: TaskTemplate };

function* requireItem(index: number, id: string): ActionGenerator<FoundItem> {
  const task = yield* taskById({ id });
  if (task) return { kind: "task", task };
  const note = yield* noteById({ id });
  if (note) return { kind: "note", note };
  const template = yield* taskTemplateById({ id });
  if (template) return { kind: "template", template };
  throw new BatchEntryError(index, `item ${id} not found`);
}

function* requireSection(index: number, id: string) {
  const section = yield* projectSectionById({ id });
  if (!section) throw new BatchEntryError(index, `section ${id} not found`);
  return section;
}

// Done tasks sort by completion, so a moved one changes only its section, as
// in the app; everything else goes to the end.
export const moveItems = action({
  name: "mcpMoveItems",
  args: { moves: v.array(v.pass<ItemMove>()) },
  handler: function* ({ moves }): ActionGenerator<void> {
    for (const [index, move] of moves.entries()) {
      const item = yield* requireItem(index, move.id);
      yield* requireSection(index, move.sectionId);
      const projectSectionId = move.sectionId;
      if (item.kind === "task" && item.task.state === "done") {
        yield* updateTask({ id: move.id, task: { projectSectionId } });
        continue;
      }
      const orderToken = generateJitteredKeyBetween(
        yield* lastOrderTokenOfSection(move.sectionId, move.id),
        null,
      );
      if (item.kind === "task") {
        yield* updateTask({
          id: move.id,
          task: { projectSectionId, orderToken },
        });
      } else if (item.kind === "note") {
        yield* updateNote({
          id: move.id,
          note: { projectSectionId, orderToken },
        });
      } else {
        yield* updateTemplate({
          id: move.id,
          template: { projectSectionId, orderToken },
        });
      }
    }
  },
});

// Trash rows keep the item's ID, so delete and restore take the same IDs.
export const restoreTrash = action({
  name: "mcpRestoreTrash",
  args: { ids: v.array(v.string()) },
  handler: function* ({ ids }): ActionGenerator<void> {
    const rows = yield* selectFrom(trashedTasksTable, "byId").where((q) =>
      ids.map((id) => q.eq("id", id)),
    );
    const trashed = new Set(rows.map((row) => row.id));
    for (const [index, id] of ids.entries()) {
      if (!trashed.has(id)) {
        throw new BatchEntryError(index, `item ${id} is not in the trash`);
      }
    }
    yield* restoreTrashedTasks({ ids });
  },
});

// Tasks and notes go to the trash; templates have none and are deleted for
// good, leaving the tasks they generated.
export const deleteItems = action({
  name: "mcpDeleteItems",
  args: { ids: v.array(v.string()) },
  handler: function* ({ ids }): ActionGenerator<{
    trashed: number;
    deletedTemplates: number;
  }> {
    const taskIds: string[] = [];
    const noteIds: string[] = [];
    const templateIds: string[] = [];
    for (const [index, id] of ids.entries()) {
      const { kind } = yield* requireItem(index, id);
      (kind === "task"
        ? taskIds
        : kind === "note"
          ? noteIds
          : templateIds
      ).push(id);
    }
    yield* trashTasks({ ids: taskIds });
    yield* trashNotes({ ids: noteIds });
    if (templateIds.length > 0) {
      yield* deleteTemplates({ taskTemplateIds: templateIds });
    }
    return {
      trashed: taskIds.length + noteIds.length,
      deletedTemplates: templateIds.length,
    };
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
      ...(draft.color === undefined ? {} : { color: draft.color }),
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
        update.color === undefined &&
        update.parentId === undefined
      ) {
        throw new BatchEntryError(index, "nothing to change");
      }
      if (project.isInbox && update.parentId !== undefined) {
        throw new BatchEntryError(index, "the inbox cannot be moved");
      }
      if (
        update.title !== undefined ||
        update.icon !== undefined ||
        update.color !== undefined
      ) {
        yield* updateProject({
          id: project.id,
          project: {
            ...(update.title === undefined ? {} : { title: update.title }),
            ...(update.icon === undefined ? {} : { icon: update.icon }),
            ...(update.color === undefined ? {} : { color: update.color }),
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
// the inbox); templates can't be trashed, so a section holding one is refused.
function* trashSectionItems(index: number, sectionId: string, label: string) {
  const template = yield* selectFrom(
    taskTemplatesTable,
    "byProjectSectionIdOrderStates",
  )
    .where((q) => q.eq("projectSectionId", sectionId))
    .first();
  if (template) {
    throw new BatchEntryError(
      index,
      `${label} has recurring templates; move them with move_items or delete them with delete_items first`,
    );
  }
  const tasks = yield* selectFrom(
    tasksTable,
    "byProjectSectionIdOrderStates",
  ).where((q) => q.eq("projectSectionId", sectionId));
  const notes = yield* selectFrom(notesTable, "byProjectSectionIdOrder").where(
    (q) => q.eq("projectSectionId", sectionId),
  );
  yield* trashTasks({ ids: tasks.map((task) => task.id) });
  yield* trashNotes({ ids: notes.map((note) => note.id) });
}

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
      for (const section of yield* projectSectionsByProjectId({
        projectId: id,
      })) {
        yield* trashSectionItems(
          index,
          section.id,
          `project "${project.title}"`,
        );
      }
    }
    yield* deleteProjectRows({ ids });
  },
});

export interface NewSection {
  projectId: string;
  title: string;
  // null puts it first; absent, last.
  afterSectionId?: string | null;
}

export interface SectionUpdate {
  id: string;
  title?: string;
  projectId?: string;
  afterSectionId?: string | null;
}

function* requireSectionProject(index: number, projectId: string) {
  const project = yield* projectById({ id: projectId });
  if (!project) {
    throw new BatchEntryError(index, `project ${projectId} not found`);
  }
  if (project.isInbox) {
    throw new BatchEntryError(index, "the inbox cannot have more sections");
  }
  return project;
}

// The neighbors a section lands between: after afterSectionId, first for null,
// last when absent.
function* sectionSlot(
  index: number,
  projectId: string,
  afterSectionId: string | null | undefined,
  movingId?: string,
): ActionGenerator<[ProjectSection | null, ProjectSection | null]> {
  const sections = (yield* projectSectionsByProjectId({ projectId })).filter(
    (section) => section.id !== movingId,
  );
  if (afterSectionId === undefined) return [sections.at(-1) ?? null, null];
  if (afterSectionId === null) return [null, sections[0] ?? null];
  const at = sections.findIndex((section) => section.id === afterSectionId);
  if (at === -1) {
    throw new BatchEntryError(
      index,
      `section ${afterSectionId} is not another section of project ${projectId}`,
    );
  }
  return [sections[at]!, sections[at + 1] ?? null];
}

export const createSections = action({
  name: "mcpCreateSections",
  args: { sections: v.array(v.pass<NewSection>()) },
  handler: function* ({ sections }): ActionGenerator<string[]> {
    const ids: string[] = [];
    for (const [index, draft] of sections.entries()) {
      yield* requireSectionProject(index, draft.projectId);
      const section = yield* createProjectSection({
        sectionDraft: { projectId: draft.projectId, title: draft.title },
        position: yield* sectionSlot(
          index,
          draft.projectId,
          draft.afterSectionId,
        ),
      });
      ids.push(section.id);
    }
    return ids;
  },
});

export const updateSections = action({
  name: "mcpUpdateSections",
  args: { updates: v.array(v.pass<SectionUpdate>()) },
  handler: function* ({ updates }): ActionGenerator<string[]> {
    const projectIds: string[] = [];
    for (const [index, update] of updates.entries()) {
      const section = yield* requireSection(index, update.id);
      if (
        update.title === undefined &&
        update.projectId === undefined &&
        update.afterSectionId === undefined
      ) {
        throw new BatchEntryError(index, "nothing to change");
      }
      const projectId = update.projectId ?? section.projectId;
      const moves =
        projectId !== section.projectId || update.afterSectionId !== undefined;
      if (moves) {
        if ((yield* projectById({ id: section.projectId }))?.isInbox) {
          throw new BatchEntryError(index, "the inbox section cannot be moved");
        }
        yield* requireSectionProject(index, projectId);
      }
      const [before, after] = moves
        ? yield* sectionSlot(
            index,
            projectId,
            update.afterSectionId,
            section.id,
          )
        : [];
      yield* updateProjectSection({
        projectSectionId: section.id,
        section: {
          ...(update.title === undefined ? {} : { title: update.title }),
          ...(moves
            ? {
                projectId,
                orderToken: generateJitteredKeyBetween(
                  before?.orderToken ?? null,
                  after?.orderToken ?? null,
                ),
              }
            : {}),
        },
      });
      projectIds.push(section.projectId, projectId);
    }
    return [...new Set(projectIds)];
  },
});

export const deleteSections = action({
  name: "mcpDeleteSections",
  args: { ids: v.array(v.string()) },
  handler: function* ({ ids }): ActionGenerator<void> {
    for (const [index, id] of ids.entries()) {
      const section = yield* requireSection(index, id);
      if ((yield* projectById({ id: section.projectId }))?.isInbox) {
        throw new BatchEntryError(index, "the inbox section cannot be deleted");
      }
      yield* trashSectionItems(index, id, `section "${section.title}"`);
    }
    yield* deleteProjectSections({ ids });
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

// Tasks, templates, notes and mindmap topics take comments; a task or note
// node's comments are its item's.
function* commentParentOf(index: number, itemId: string) {
  for (const parentType of [taskType, taskTemplateType, noteType] as const) {
    const parent = { parentType, parentId: itemId };
    if (yield* attachmentParentExists(parent)) return parent;
  }
  const node = yield* mindmapNodeOrRootById({ id: itemId });
  if (node && node.taskId === null && node.noteId === undefined) {
    return { parentType: mindmapNodeType, parentId: itemId } as const;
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

export interface NewNote {
  title: string;
  content?: string;
  sensitive?: boolean;
  sectionId?: string;
}

export interface NoteUpdate {
  id: string;
  title?: string;
  content?: string | null;
  sensitive?: boolean;
}

export const createNotes = action({
  name: "mcpCreateNotes",
  args: { notes: v.array(v.pass<NewNote>()) },
  handler: function* ({ notes }): ActionGenerator<string[]> {
    const ids: string[] = [];
    for (const [index, draft] of notes.entries()) {
      const sectionId = draft.sectionId ?? (yield* inboxProjectSectionId({}));
      yield* requireSection(index, sectionId);
      const note = yield* createNoteInSection({
        projectSectionId: sectionId,
        position: "append",
        noteAttrs: {
          title: draft.title,
          ...(draft.content === undefined ? {} : { content: draft.content }),
          ...(draft.sensitive ? { sensitive: true } : {}),
        },
      });
      ids.push(note.id);
    }
    return ids;
  },
});

export const updateNotes = action({
  name: "mcpUpdateNotes",
  args: { updates: v.array(v.pass<NoteUpdate>()) },
  handler: function* ({ updates }): ActionGenerator<void> {
    for (const [index, update] of updates.entries()) {
      if (!(yield* noteById({ id: update.id }))) {
        throw new BatchEntryError(index, `note ${update.id} not found`);
      }
      if (
        update.title === undefined &&
        update.content === undefined &&
        update.sensitive === undefined
      ) {
        throw new BatchEntryError(index, "nothing to change");
      }
      yield* updateNote({
        id: update.id,
        note: {
          ...(update.title === undefined ? {} : { title: update.title }),
          ...(update.sensitive === undefined
            ? {}
            : { sensitive: update.sensitive }),
          ...(update.content === undefined
            ? {}
            : { content: update.content ?? "" }),
        },
      });
    }
  },
});

export interface NewChecklistItem {
  itemId: string;
  text: string;
  done?: boolean;
}

export interface ChecklistItemUpdate {
  id: string;
  text?: string;
  state?: "todo" | "done";
}

function* requireChecklistItem(index: number, id: string) {
  const item = yield* checklistItemById({ id });
  if (!item) throw new BatchEntryError(index, `checklist item ${id} not found`);
  return item;
}

// Returns the tasks and templates whose checklists changed, for the read-back.
export const addChecklistItems = action({
  name: "mcpAddChecklistItems",
  args: { items: v.array(v.pass<NewChecklistItem>()) },
  handler: function* ({ items }): ActionGenerator<string[]> {
    for (const [index, draft] of items.entries()) {
      const parent = yield* requireItem(index, draft.itemId);
      if (parent.kind === "note") {
        throw new BatchEntryError(index, "notes have no checklist");
      }
      const item = yield* createItem({
        item: {
          parentType: parent.kind === "task" ? taskType : taskTemplateType,
          parentId: draft.itemId,
          content: draft.text,
        },
      });
      if (draft.done) {
        yield* setChecklistItemState({ id: item.id, state: "done" });
      }
    }
    return [...new Set(items.map((item) => item.itemId))];
  },
});

export const updateChecklistItems = action({
  name: "mcpUpdateChecklistItems",
  args: { updates: v.array(v.pass<ChecklistItemUpdate>()) },
  handler: function* ({ updates }): ActionGenerator<string[]> {
    const parentIds: string[] = [];
    for (const [index, update] of updates.entries()) {
      const item = yield* requireChecklistItem(index, update.id);
      if (update.text === undefined && update.state === undefined) {
        throw new BatchEntryError(index, "nothing to change");
      }
      if (update.text !== undefined) {
        yield* updateItem({ id: item.id, item: { content: update.text } });
      }
      if (update.state !== undefined) {
        yield* setChecklistItemState({ id: item.id, state: update.state });
      }
      parentIds.push(item.parentId);
    }
    return [...new Set(parentIds)];
  },
});

export const deleteChecklistItems = action({
  name: "mcpDeleteChecklistItems",
  args: { ids: v.array(v.string()) },
  handler: function* ({ ids }): ActionGenerator<string[]> {
    const parentIds: string[] = [];
    for (const [index, id] of ids.entries()) {
      parentIds.push((yield* requireChecklistItem(index, id)).parentId);
    }
    yield* deleteChecklistRows({ ids });
    return [...new Set(parentIds)];
  },
});

type ItemKind = FoundItem["kind"];

export interface ItemConversion {
  id: string;
  to: ItemKind;
  repeatRule?: string;
}

// Every conversion writes a new row with a new ID; comments, files, mindmap
// places and (between tasks and templates) checklists follow it. Notes and
// templates convert through a task.
export const convertItems = action({
  name: "mcpConvertItems",
  args: { conversions: v.array(v.pass<ItemConversion>()) },
  handler: function* ({
    conversions,
  }): ActionGenerator<{ from: string; to: string }[]> {
    const converted: { from: string; to: string }[] = [];
    for (const [index, conversion] of conversions.entries()) {
      const item = yield* requireItem(index, conversion.id);
      if (item.kind === conversion.to) {
        throw new BatchEntryError(
          index,
          `${conversion.id} is already a ${item.kind}`,
        );
      }
      if (conversion.to === "template" && conversion.repeatRule === undefined) {
        throw new BatchEntryError(index, "a template needs a repeatRule");
      }
      if (conversion.to !== "template" && conversion.repeatRule !== undefined) {
        throw new BatchEntryError(index, "repeatRule is only for templates");
      }

      let task: Task;
      if (item.kind === "task") task = item.task;
      else if (item.kind === "note") {
        task = yield* convertNoteToTask({ noteId: item.note.id });
      } else {
        task = yield* createTaskFromTemplate({ taskTemplate: item.template });
      }

      let id = task.id;
      if (conversion.to === "note") {
        id = (yield* convertTaskToNote({ taskId: task.id })).id;
      } else if (conversion.to === "template") {
        const now = Date.now();
        id = (yield* createTaskTemplateFromTask({
          task,
          now,
          data: {
            ...(task.nature === undefined ? {} : { nature: task.nature }),
            repeatRule: conversion.repeatRule!,
            repeatRuleDtStart: now,
          },
        })).id;
      }
      converted.push({ from: conversion.id, to: id });
    }
    return converted;
  },
});

export interface NewTemplate {
  title: string;
  content?: string;
  sectionId?: string;
  repeatRule: string;
  time?: string;
  nature?: Nature;
  durationMinutes?: number;
  sensitive?: boolean;
  checklist?: string[];
}

export interface TemplateUpdate {
  id: string;
  title?: string;
  content?: string | null;
  repeatRule?: string;
  time?: string | null;
  nature?: Nature | null;
  durationMinutes?: number | null;
  sensitive?: boolean;
}

// Due tasks appear on the next call: openSpace generates them.
export const createTemplates = action({
  name: "mcpCreateTemplates",
  args: { templates: v.array(v.pass<NewTemplate>()) },
  handler: function* ({ templates }): ActionGenerator<string[]> {
    const ids: string[] = [];
    const now = Date.now();
    for (const [index, draft] of templates.entries()) {
      const sectionId = draft.sectionId ?? (yield* inboxProjectSectionId({}));
      yield* requireSection(index, sectionId);
      const template = yield* createTaskTemplate({
        now,
        template: {
          title: draft.title,
          projectSectionId: sectionId,
          orderToken: generateJitteredKeyBetween(
            yield* lastOrderTokenOfSection(sectionId, ""),
            null,
          ),
          repeatRule: draft.repeatRule,
          repeatRuleDtStart: now,
          ...(draft.content === undefined ? {} : { content: draft.content }),
          ...(draft.time === undefined ? {} : { time: draft.time }),
          ...(draft.nature === undefined ? {} : { nature: draft.nature }),
          ...(draft.durationMinutes === undefined
            ? {}
            : { durationMinutes: draft.durationMinutes }),
          ...(draft.sensitive ? { sensitive: true } : {}),
        },
      });
      for (const content of draft.checklist ?? []) {
        yield* createItem({
          item: {
            parentType: taskTemplateType,
            parentId: template.id,
            content,
          },
        });
      }
      ids.push(template.id);
    }
    return ids;
  },
});

export const updateTemplates = action({
  name: "mcpUpdateTemplates",
  args: { updates: v.array(v.pass<TemplateUpdate>()) },
  handler: function* ({ updates }): ActionGenerator<void> {
    for (const [index, update] of updates.entries()) {
      const current = yield* taskTemplateById({ id: update.id });
      if (!current) {
        throw new BatchEntryError(index, `template ${update.id} not found`);
      }
      const { id: _, ...fields } = update;
      if (Object.values(fields).every((value) => value === undefined)) {
        throw new BatchEntryError(index, "nothing to change");
      }
      const proposed: TaskTemplate = {
        ...current,
        ...(update.title === undefined ? {} : { title: update.title }),
        ...(typeof update.content === "string"
          ? { content: update.content }
          : {}),
        ...(typeof update.nature === "string" ? { nature: update.nature } : {}),
        ...(update.sensitive === undefined
          ? {}
          : { sensitive: update.sensitive }),
        ...(update.repeatRule === undefined
          ? {}
          : { repeatRule: update.repeatRule }),
        ...(update.time === undefined ? {} : { time: update.time }),
        ...(update.durationMinutes === undefined
          ? {}
          : { durationMinutes: update.durationMinutes }),
      };
      if (update.content === null) delete proposed.content;
      if (update.nature === null) delete proposed.nature;
      yield* replaceTaskTemplate({
        template: syncItemRichText(current, proposed),
      });
    }
  },
});

export interface ItemReorder {
  id: string;
  // null puts the item first.
  afterId: string | null;
  in?: "section" | "day" | "stash";
}

export type ReorderedList =
  | { kind: "section"; projectId: string; sectionId: string }
  | { kind: "day"; date: string }
  | { kind: "stash" };

const firstOtherToken = <T extends { id: string; orderToken: string }>(
  rows: T[],
  movingId: string,
) => rows.find((row) => row.id !== movingId)?.orderToken;

// The token of the section's first item after `after` (null: from the top),
// one bounded read per item table.
function* sectionTokenAfter(
  sectionId: string,
  after: string | null,
  movingId: string,
) {
  const tokens = [
    firstOtherToken(
      yield* selectFrom(tasksTable, "byProjectSectionIdOrderStates")
        .where((q) => {
          const base = q.eq("projectSectionId", sectionId).eq("state", "todo");
          return after === null ? base : base.gt("orderToken", after);
        })
        .limit(2),
      movingId,
    ),
    firstOtherToken(
      yield* selectFrom(taskTemplatesTable, "byProjectSectionIdOrderStates")
        .where((q) => {
          const base = q.eq("projectSectionId", sectionId);
          return after === null ? base : base.gt("orderToken", after);
        })
        .limit(2),
      movingId,
    ),
    firstOtherToken(
      yield* selectFrom(notesTable, "byProjectSectionIdOrder")
        .where((q) => {
          const base = q.eq("projectSectionId", sectionId);
          return after === null ? base : base.gt("orderToken", after);
        })
        .limit(2),
      movingId,
    ),
  ].filter((token) => token !== undefined);
  return tokens.length === 0
    ? null
    : tokens.reduce((min, token) => (token < min ? token : min));
}

function* reorderInSection(
  index: number,
  item: FoundItem,
  afterId: string | null,
): ActionGenerator<ReorderedList> {
  const row =
    item.kind === "task"
      ? item.task
      : item.kind === "note"
        ? item.note
        : item.template;
  if (item.kind === "task" && item.task.state === "done") {
    throw new BatchEntryError(
      index,
      "completed tasks are ordered by completion and cannot be reordered",
    );
  }
  let after: string | null = null;
  if (afterId !== null) {
    if (afterId === row.id) {
      throw new BatchEntryError(index, "an item cannot go after itself");
    }
    const sibling = yield* requireItem(index, afterId);
    const siblingRow =
      sibling.kind === "task"
        ? sibling.task
        : sibling.kind === "note"
          ? sibling.note
          : sibling.template;
    if (
      siblingRow.projectSectionId !== row.projectSectionId ||
      (sibling.kind === "task" && sibling.task.state === "done")
    ) {
      throw new BatchEntryError(
        index,
        `${afterId} is not a todo item of the same section`,
      );
    }
    after = siblingRow.orderToken;
  }
  const orderToken = generateJitteredKeyBetween(
    after,
    yield* sectionTokenAfter(row.projectSectionId, after, row.id),
  );
  if (item.kind === "task") {
    yield* updateTask({ id: row.id, task: { orderToken } });
  } else if (item.kind === "note") {
    yield* updateNote({ id: row.id, note: { orderToken } });
  } else {
    yield* updateTemplate({ id: row.id, template: { orderToken } });
  }
  const section = yield* projectSectionById({ id: row.projectSectionId });
  return {
    kind: "section",
    projectId: section!.projectId,
    sectionId: row.projectSectionId,
  };
}

function* reorderInDay(
  index: number,
  taskId: string,
  afterId: string | null,
): ActionGenerator<ReorderedList> {
  const entry = yield* dailyEntryByTaskId({ taskId });
  if (!entry) throw new BatchEntryError(index, "task is not scheduled");
  let after: string | null = null;
  if (afterId !== null) {
    const sibling = yield* dailyEntryByTaskId({ taskId: afterId });
    if (
      !sibling ||
      sibling.dailyListId !== entry.dailyListId ||
      afterId === taskId
    ) {
      throw new BatchEntryError(
        index,
        `${afterId} is not another task of the same day`,
      );
    }
    after = sibling.orderToken;
  }
  const next = firstOtherToken(
    yield* selectFrom(dailyEntriesTable, "byDailyListIdTokenOrdered")
      .where((q) => {
        const base = q.eq("dailyListId", entry.dailyListId);
        return after === null ? base : base.gt("orderToken", after);
      })
      .limit(2),
    entry.id,
  );
  yield* updateDailyEntry({
    id: entry.id,
    entry: { orderToken: generateJitteredKeyBetween(after, next ?? null) },
  });
  const list = yield* dailyListById({ id: entry.dailyListId });
  return { kind: "day", date: list!.date };
}

function* reorderInStash(
  index: number,
  taskId: string,
  afterId: string | null,
): ActionGenerator<ReorderedList> {
  const entry = yield* stashEntryByTaskId({ taskId });
  if (!entry) throw new BatchEntryError(index, "task is not in the stash");
  let after: string | null = null;
  if (afterId !== null) {
    const sibling = yield* stashEntryByTaskId({ taskId: afterId });
    if (!sibling || afterId === taskId) {
      throw new BatchEntryError(index, `${afterId} is not another stash task`);
    }
    after = sibling.orderToken;
  }
  const ordered = selectFrom(stashEntriesTable, "byTokenOrdered");
  const next = firstOtherToken(
    yield* (
      after === null ? ordered : ordered.where((q) => q.gt("orderToken", after))
    ).limit(2),
    entry.id,
  );
  yield* updateStashEntry({
    id: entry.id,
    entry: { orderToken: generateJitteredKeyBetween(after, next ?? null) },
  });
  return { kind: "stash" };
}

// Returns each list touched once, in order, for the read-back.
export const reorderItems = action({
  name: "mcpReorderItems",
  args: { moves: v.array(v.pass<ItemReorder>()) },
  handler: function* ({ moves }): ActionGenerator<ReorderedList[]> {
    const lists = new Map<string, ReorderedList>();
    for (const [index, move] of moves.entries()) {
      const where = move.in ?? "section";
      let list: ReorderedList;
      if (where === "section") {
        list = yield* reorderInSection(
          index,
          yield* requireItem(index, move.id),
          move.afterId,
        );
      } else {
        yield* requireTask(index, move.id);
        list =
          where === "day"
            ? yield* reorderInDay(index, move.id, move.afterId)
            : yield* reorderInStash(index, move.id, move.afterId);
      }
      lists.set(JSON.stringify(list), list);
    }
    return [...lists.values()];
  },
});

export interface NewMindmapNode {
  // Exactly one of title, taskId, noteId.
  title?: string;
  taskId?: string;
  noteId?: string;
  content?: string;
  children?: NewMindmapNode[];
}

export interface MindmapNodeAdd extends NewMindmapNode {
  // A node or map ID to add under (last), or a sibling to add after.
  parentId?: string;
  afterId?: string;
}

export interface MindmapNodeUpdate {
  id: string;
  title?: string;
  content?: string | null;
  collapsed?: boolean;
  sensitive?: boolean;
  mindmapName?: string;
  parentId?: string;
  afterId?: string;
}

function placementOf(
  entry: Entry,
  { parentId, afterId }: { parentId?: string; afterId?: string },
): MindmapPlacement {
  if ((parentId === undefined) === (afterId === undefined)) {
    throw new BatchEntryError(entry, "pass either parentId or afterId");
  }
  return afterId === undefined
    ? { parentId: parentId!, position: "last" }
    : { siblingId: afterId, edge: "after" };
}

function* requireMindmapNode(entry: Entry, id: string) {
  const node = yield* mindmapNodeOrRootById({ id });
  if (!node) throw new BatchEntryError(entry, `mindmap node ${id} not found`);
  return node;
}

function* withMindmapError<T>(
  entry: Entry,
  write: ActionGenerator<T>,
): ActionGenerator<T> {
  try {
    return yield* write;
  } catch (error) {
    if (error instanceof BatchEntryError) throw error;
    throw new BatchEntryError(
      entry,
      error instanceof Error ? error.message : String(error),
    );
  }
}

function* addMindmapNode(
  entry: Entry,
  mindmapId: string,
  placement: MindmapPlacement,
  draft: NewMindmapNode,
): ActionGenerator<string> {
  const kinds = [draft.title, draft.taskId, draft.noteId].filter(
    (value) => value !== undefined,
  );
  if (kinds.length !== 1) {
    throw new BatchEntryError(
      entry,
      "pass exactly one of title, taskId, noteId",
    );
  }
  if (draft.content !== undefined && draft.title === undefined) {
    throw new BatchEntryError(
      entry,
      "only topics have their own description; update the task or note instead",
    );
  }
  const node = yield* withMindmapError(
    entry,
    createMindmapNode({
      mindmapId,
      placement,
      ...(draft.title === undefined ? {} : { title: draft.title }),
      ...(draft.taskId === undefined ? {} : { taskId: draft.taskId }),
      ...(draft.noteId === undefined ? {} : { noteId: draft.noteId }),
    }),
  );
  if (draft.content !== undefined) {
    yield* updateMindmapNode({ id: node.id, node: { content: draft.content } });
  }
  const prefix =
    typeof entry === "number" ? `Entry #${entry + 1}, ` : `${entry}, `;
  for (const [index, child] of (draft.children ?? []).entries()) {
    yield* addMindmapNode(
      `${prefix}node #${index + 1}`,
      mindmapId,
      { parentId: node.id, position: "last" },
      child,
    );
  }
  return node.id;
}

export const createMindmapWithNodes = action({
  name: "mcpCreateMindmap",
  args: { title: v.string(), nodes: v.array(v.pass<NewMindmapNode>()) },
  handler: function* ({ title, nodes }): ActionGenerator<string> {
    const mindmap = yield* createMindmap({ title });
    for (const [index, draft] of nodes.entries()) {
      yield* addMindmapNode(
        `node #${index + 1}`,
        mindmap.id,
        { parentId: mindmap.id, position: "last" },
        draft,
      );
    }
    return mindmap.id;
  },
});

// Returns the maps touched, for the read-back.
export const addMindmapNodes = action({
  name: "mcpAddMindmapNodes",
  args: { nodes: v.array(v.pass<MindmapNodeAdd>()) },
  handler: function* ({ nodes }): ActionGenerator<string[]> {
    const mindmapIds: string[] = [];
    for (const [index, draft] of nodes.entries()) {
      const placement = placementOf(index, draft);
      const anchor = yield* requireMindmapNode(
        index,
        draft.afterId ?? draft.parentId!,
      );
      yield* addMindmapNode(index, anchor.mindmapId, placement, draft);
      mindmapIds.push(anchor.mindmapId);
    }
    return [...new Set(mindmapIds)];
  },
});

export const updateMindmapNodes = action({
  name: "mcpUpdateMindmapNodes",
  args: { updates: v.array(v.pass<MindmapNodeUpdate>()) },
  handler: function* ({ updates }): ActionGenerator<string[]> {
    const mindmapIds: string[] = [];
    for (const [index, update] of updates.entries()) {
      const node = yield* requireMindmapNode(index, update.id);
      const isItem = node.taskId !== null || node.noteId !== undefined;
      const isCenter = isMindmapRoot(node);
      const moves =
        update.parentId !== undefined || update.afterId !== undefined;
      if (
        update.title === undefined &&
        update.content === undefined &&
        update.collapsed === undefined &&
        update.sensitive === undefined &&
        update.mindmapName === undefined &&
        !moves
      ) {
        throw new BatchEntryError(index, "nothing to change");
      }
      if (
        isItem &&
        (update.title !== undefined ||
          update.content !== undefined ||
          update.sensitive !== undefined)
      ) {
        throw new BatchEntryError(
          index,
          "this node shows a task or note; update the item instead",
        );
      }
      if (isCenter && update.sensitive !== undefined) {
        throw new BatchEntryError(
          index,
          "the central topic names the map and cannot be sensitive",
        );
      }
      if (isCenter && moves) {
        throw new BatchEntryError(index, "the central topic cannot move");
      }
      if (!isCenter && update.mindmapName !== undefined) {
        throw new BatchEntryError(
          index,
          "mindmapName renames a map; pass the map's ID",
        );
      }
      if (update.mindmapName !== undefined) {
        yield* updateMindmap({
          id: node.mindmapId,
          mindmap: { title: update.mindmapName.trim() },
        });
      }
      const fields = {
        ...(update.title === undefined ? {} : { title: update.title }),
        ...(update.content === undefined
          ? {}
          : { content: update.content ?? "" }),
        ...(update.collapsed === undefined
          ? {}
          : { collapsed: update.collapsed }),
        ...(update.sensitive === undefined
          ? {}
          : { sensitive: update.sensitive }),
      };
      if (Object.keys(fields).length > 0) {
        yield* updateMindmapNode({ id: node.id, node: fields });
      }
      if (moves) {
        const placement = placementOf(index, update);
        const target = yield* requireMindmapNode(
          index,
          update.afterId ?? update.parentId!,
        );
        if (target.mindmapId !== node.mindmapId) {
          throw new BatchEntryError(index, "nodes move within their map");
        }
        yield* withMindmapError(
          index,
          moveMindmapNodes({ ids: [node.id], placement }),
        );
      }
      mindmapIds.push(node.mindmapId);
    }
    return [...new Set(mindmapIds)];
  },
});

// A map's ID is its central topic's, so passing it deletes the whole map.
export const deleteMindmapNodesOrMaps = action({
  name: "mcpDeleteMindmapNodes",
  args: { ids: v.array(v.string()) },
  handler: function* ({ ids }): ActionGenerator<{
    nodes: number;
    mindmaps: number;
  }> {
    const nodeIds: string[] = [];
    const mapIds: string[] = [];
    for (const [index, id] of ids.entries()) {
      const node = yield* requireMindmapNode(index, id);
      (isMindmapRoot(node) ? mapIds : nodeIds).push(id);
    }
    yield* deleteMindmapNodes({ ids: nodeIds });
    for (const id of mapIds) yield* deleteMindmap({ id });
    return { nodes: nodeIds.length, mindmaps: mapIds.length };
  },
});
