import {
  deleteRows,
  insert,
  selectFrom,
  upsert,
  v,
} from "@will-be-done/hyperdb";
import { uuidv7 } from "uuidv7";
import { action, selector } from "../builders";
import { createdByField, keepCreatedBy } from "../traits";
import { appById, appCanDrop } from "./app";
import {
  projectSectionItemById,
  projectSectionItemNeighbors,
  projectSectionItemSiblings,
} from "./projectSectionItems";
import { firstProjectSectionChild } from "./projectSections";
import { deleteTasks, taskById, updateTask } from "./tasks";
import { updateTemplate } from "./taskTemplates";
import { registerModelSlice } from "./maps";
import {
  detachMindmapNodesOfItems,
  mindmapNodesByNoteIds,
  relinkMindmapNodes,
} from "./mindmaps";
import { syncItemRichText } from "./richTextItems";
import {
  ensureInlineAttachmentLinks,
  moveItemAttachments,
  withAutoCoverAttachment,
} from "./attachments";
import { moveItemComments } from "./comments";
import { generateKeyPositionedBetween } from "./utils";
import {
  isDailyEntry,
  isNote,
  isTask,
  isTaskTemplate,
  Note,
  noteType,
  notesTable,
  possibleModelType,
  Task,
  tasksTable,
  taskType,
  trashedTasksTable,
  trashedTaskType,
  type TrashedTaskRow,
  type TrashSnapshot,
  keepSensitive,
} from "./tables";

export const defaultNote: Note = {
  type: noteType,
  id: "default-note-id",
  title: "default note",
  orderToken: "",
  createdAt: 0,
  projectSectionId: "abeee7aa-8bf4-4a5f-9167-ce42ad6187b6",
};

const richTextOf = ({
  title,
  content,
  titleDoc,
  contentDoc,
  coverAttachmentId,
}: Pick<
  Note,
  "title" | "content" | "titleDoc" | "contentDoc" | "coverAttachmentId"
>) => ({
  title,
  ...(content === undefined ? {} : { content }),
  ...(titleDoc === undefined ? {} : { titleDoc }),
  ...(contentDoc === undefined ? {} : { contentDoc }),
  ...(coverAttachmentId === undefined ? {} : { coverAttachmentId }),
});

export const noteById = selector({
  name: "noteById",
  args: { id: v.string() },
  handler: function* noteById({ id }) {
    const notes = yield* selectFrom(notesTable, "byId")
      .where((q) => q.eq("id", id))
      .limit(1);
    return notes[0] as Note | undefined;
  },
});

export const noteByIdOrDefault = selector({
  name: "noteByIdOrDefault",
  args: { id: v.string() },
  handler: function* noteByIdOrDefault({ id }) {
    return (yield* noteById({ id })) ?? defaultNote;
  },
});

export const allNotes = selector({
  name: "allNotes",
  args: {},
  handler: function* allNotes() {
    return yield* selectFrom(notesTable, "byProjectSectionIdOrder");
  },
});

export const updateNote = action({
  name: "updateNote",
  args: {
    id: v.string(),
    note: v.partial(notesTable.v()),
  },
  handler: function* updateNote({ id, note }) {
    const noteInState = yield* noteById({ id });
    if (!noteInState) throw new Error("Note not found");

    const updatedNote = yield* withAutoCoverAttachment(
      syncItemRichText(noteInState, {
        ...noteInState,
        ...note,
      }),
      noteInState,
    );
    yield* upsert(notesTable, [updatedNote]);
    yield* ensureInlineAttachmentLinks(noteType, id, updatedNote, noteInState);
    return updatedNote;
  },
});

export const deleteNotes = action({
  name: "deleteNotes",
  args: { ids: v.array(v.string()) },
  handler: function* deleteNotes({ ids }) {
    yield* deleteRows(notesTable, ids);
    yield* detachMindmapNodesOfItems({ ids });
  },
});

export const trashNotes = action({
  name: "trashNotes",
  args: { ids: v.array(v.string()) },
  handler: function* trashNotes({ ids }) {
    if (ids.length === 0) return;
    const notes = yield* selectFrom(notesTable, "byId").where((q) =>
      ids.map((id) => q.eq("id", id)),
    );
    if (notes.length === 0) return;

    const noteIds = notes.map((note) => note.id);
    const mindmapNodes = yield* mindmapNodesByNoteIds({ noteIds });
    const trashedAt = Date.now();
    const trashed = notes.map(
      (note): TrashedTaskRow => ({
        type: trashedTaskType,
        id: note.id,
        trashedAt,
        snapshot: JSON.stringify({
          note,
          mindmapNodes: mindmapNodes.filter((node) => node.noteId === note.id),
        } satisfies TrashSnapshot),
      }),
    );
    yield* deleteNotes({ ids: noteIds });
    yield* insert(trashedTasksTable, trashed);
  },
});

export const createNoteNextToSectionItem = action({
  name: "createNoteNextToSectionItem",
  args: {
    itemId: v.string(),
    position: v.union(v.literal("before"), v.literal("after")),
    projectSectionId: v.optional(v.string()),
  },
  handler: function* createNoteNextToSectionItem({
    itemId,
    position,
    projectSectionId,
  }) {
    const item = yield* projectSectionItemById({ id: itemId });
    if (!item) throw new Error("Item not found");
    const sectionId = projectSectionId ?? item.projectSectionId;

    const note: Note = {
      type: noteType,
      id: uuidv7(),
      title: "",
      projectSectionId: sectionId,
      orderToken: generateKeyPositionedBetween(
        item,
        yield* projectSectionItemNeighbors({
          itemId,
          projectSectionId: sectionId,
        }),
        position,
      ),
      createdAt: Date.now(),
      ...(yield* createdByField()),
    };
    yield* insert(notesTable, [note]);
    return note;
  },
});

export const moveNoteToProject = action({
  name: "moveNoteToProject",
  args: {
    noteId: v.string(),
    projectId: v.string(),
  },
  handler: function* moveNoteToProject({ noteId, projectId }) {
    const firstSection = yield* firstProjectSectionChild({ projectId });
    if (!firstSection) throw new Error("No sections found");

    yield* updateNote({
      id: noteId,
      note: { projectSectionId: firstSection.id },
    });
  },
});

export const convertTaskToNote = action({
  name: "convertTaskToNote",
  args: { taskId: v.string(), id: v.optional(v.string()) },
  handler: function* convertTaskToNote({ taskId, id = uuidv7() }) {
    const task = yield* taskById({ id: taskId });
    if (!task) throw new Error("Task not found");
    if (id === task.id) throw new Error("Conversion needs a new ID");

    yield* relinkMindmapNodes({
      from: task.id,
      to: { type: "note", id },
    });
    yield* moveItemAttachments(
      { parentType: taskType, parentId: task.id },
      { parentType: noteType, parentId: id },
    );
    yield* moveItemComments(
      { parentType: taskType, parentId: task.id },
      { parentType: noteType, parentId: id },
    );
    yield* deleteTasks({ ids: [task.id] });

    const note: Note = {
      type: noteType,
      id,
      ...richTextOf(task),
      projectSectionId: task.projectSectionId,
      orderToken: task.orderToken,
      createdAt: task.createdAt,
      ...keepCreatedBy(task),
      ...keepSensitive(task),
    };
    yield* insert(notesTable, [note]);
    return note;
  },
});

export const convertNoteToTask = action({
  name: "convertNoteToTask",
  args: { noteId: v.string(), id: v.optional(v.string()) },
  handler: function* convertNoteToTask({ noteId, id = uuidv7() }) {
    const note = yield* noteById({ id: noteId });
    if (!note) throw new Error("Note not found");
    if (id === note.id) throw new Error("Conversion needs a new ID");

    yield* relinkMindmapNodes({
      from: note.id,
      to: { type: "task", id },
    });
    yield* moveItemAttachments(
      { parentType: noteType, parentId: note.id },
      { parentType: taskType, parentId: id },
    );
    yield* moveItemComments(
      { parentType: noteType, parentId: note.id },
      { parentType: taskType, parentId: id },
    );
    yield* deleteNotes({ ids: [note.id] });

    const task: Task = {
      type: taskType,
      id,
      ...richTextOf(note),
      state: "todo",
      projectSectionId: note.projectSectionId,
      orderToken: note.orderToken,
      lastToggledAt: Date.now(),
      createdAt: note.createdAt,
      ...keepCreatedBy(note),
      ...keepSensitive(note),
      nature: "unknown",
      templateId: null,
      templateDate: null,
    };
    yield* insert(tasksTable, [task]);
    return task;
  },
});

export const noteCanDrop = selector({
  name: "noteCanDrop",
  args: {
    noteId: v.string(),
    dropId: v.string(),
    dropModelType: possibleModelType,
  },
  handler: function* noteCanDrop({ noteId, dropId, dropModelType }) {
    // App drops unwrap stash entries before calling the item handler.
    if (dropModelType === "stashEntry") return false;

    return yield* appCanDrop({
      id: noteId,
      modelType: noteType,
      dropId,
      dropModelType,
    });
  },
});

export const noteHandleDrop = action({
  name: "noteHandleDrop",
  args: {
    noteId: v.string(),
    dropId: v.string(),
    dropModelType: possibleModelType,
    edge: v.union(v.literal("top"), v.literal("bottom")),
  },
  handler: function* noteHandleDrop({ noteId, dropId, dropModelType, edge }) {
    if (!(yield* noteCanDrop({ noteId, dropId, dropModelType }))) return;

    const note = yield* noteById({ id: noteId });
    if (!note) return;

    const dropItem = yield* appById({ id: dropId, modelType: dropModelType });
    if (!dropItem) return;

    const position = {
      projectSectionId: note.projectSectionId,
      orderToken: generateKeyPositionedBetween(
        note,
        yield* projectSectionItemSiblings({ itemId: noteId }),
        edge === "top" ? "before" : "after",
      ),
    };

    if (isTask(dropItem)) {
      yield* updateTask({ id: dropItem.id, task: position });
    } else if (isTaskTemplate(dropItem)) {
      yield* updateTemplate({ id: dropItem.id, template: position });
    } else if (isNote(dropItem)) {
      yield* updateNote({ id: dropItem.id, note: position });
    } else if (isDailyEntry(dropItem)) {
      // Moves the underlying task and keeps its daily entry.
      yield* updateTask({ id: dropItem.taskId, task: position });
    }
  },
});

const notesSlice = {
  byId: noteById,
  delete: trashNotes,
  canDrop: noteCanDrop,
  handleDrop: noteHandleDrop,
};

registerModelSlice(notesSlice, notesTable, noteType);
