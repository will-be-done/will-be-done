import { describe, expect, test } from "vitest";
import {
  createAction,
  createSelector,
  DB,
  execSync,
  type HyperDB,
  insert,
  selectFrom,
  selectSync,
  syncDispatch,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { currentUserTrait, dbIdTrait } from "../traits";
import { richTextDocToMarkdown, seedRichTextDoc } from "../common/richText";
import { registeredSpaceSyncableTables } from "./syncMap";
import {
  type CommentParentType,
  commentsTable,
  mindmapNodeType,
  noteType,
  projectSectionsTable,
  projectSectionType,
  tasksTable,
  taskTemplateType,
  taskType,
  type Task,
} from "./tables";
import {
  createComment,
  deleteComments,
  itemComments,
  updateComment,
} from "./comments";
import { createTaskFromTemplate, taskById, trashTasks } from "./tasks";
import { convertNoteToTask, convertTaskToNote } from "./notes";
import { createTaskTemplateFromTask, taskTemplateById } from "./taskTemplates";
import { emptyTrash, restoreTrashedTasks } from "./trash";
import { deleteItemsByIds } from "./items";
import { getSpaceBackup, loadSpaceBackup } from "./backup";
import {
  convertMindmapNodeToTask,
  createMindmap,
  createMindmapNode,
  deleteMindmap,
  deleteMindmapNodes,
  discardEmptyMindmapTopic,
} from "./mindmaps";

const action = createAction();
const selector = createSelector();

const task = (id: string): Task => ({
  type: taskType,
  id,
  title: id,
  state: "todo",
  projectSectionId: "section",
  orderToken: id === "t1" ? "a1" : "a2",
  lastToggledAt: 0,
  nature: "unknown",
  createdAt: 0,
  templateId: null,
  templateDate: null,
});

const seed = action({
  name: "seedCommentTest",
  args: {},
  handler: function* () {
    yield* insert(projectSectionsTable, [
      {
        type: projectSectionType,
        id: "section",
        title: "Section",
        orderToken: "a",
        projectId: "project",
        createdAt: 0,
      },
    ]);
    yield* insert(tasksTable, [task("t1"), task("t2")]);
  },
});

function createDB() {
  const db = new DB(new BptreeInmemDriver(), {
    traits: [dbIdTrait("space", "a0000000-0000-4000-8000-000000000001")],
  });
  execSync(db.loadTables(registeredSpaceSyncableTables));
  syncDispatch(db, seed({}));
  return db;
}

const commentsOf = (
  db: HyperDB,
  parentId: string,
  parentType: CommentParentType = taskType,
) =>
  selectSync(db, {
    selector: itemComments,
    args: { parentType, parentId },
  }).map((comment) => comment.content);

const comment = (
  db: HyperDB,
  parentId: string,
  content: string,
  parentType: CommentParentType = taskType,
) =>
  syncDispatch(
    db,
    createComment({ parentType, parentId, content, id: content }),
  );

const allCommentRows = selector({
  name: "allCommentRowsTest",
  args: {},
  handler: function* () {
    return yield* selectFrom(commentsTable, "byIds");
  },
});
const allComments = (db: HyperDB) =>
  selectSync(db, { selector: allCommentRows, args: {} });

describe("comments", () => {
  test("keep markdown and doc in step and list oldest first", () => {
    const db = createDB();
    const fromText = comment(db, "t1", "first *one*");
    expect(richTextDocToMarkdown(fromText.contentDoc!, "content")).toBe(
      "first *one*",
    );
    const fromDoc = syncDispatch(
      db,
      createComment({
        parentType: taskType,
        parentId: "t1",
        contentDoc: seedRichTextDoc("- second", "content"),
      }),
    );
    expect(fromDoc.content).toBe("- second");
    expect(commentsOf(db, "t1")).toEqual(["first *one*", "- second"]);

    const edited = syncDispatch(
      db,
      updateComment({ id: fromText.id, comment: { content: "edited" } }),
    );
    expect(richTextDocToMarkdown(edited.contentDoc!, "content")).toBe("edited");
    expect(edited.createdAt).toBe(fromText.createdAt);

    syncDispatch(db, deleteComments({ ids: [fromDoc.id] }));
    expect(commentsOf(db, "t1")).toEqual(["edited"]);
  });

  test("need text and an item that takes comments", () => {
    const db = createDB();
    syncDispatch(db, createMindmap({ id: "map" }));
    const taskNode = syncDispatch(
      db,
      createMindmapNode({
        mindmapId: "map",
        taskId: "t1",
        placement: { parentId: "map", position: "last" },
      }),
    );

    expect(() => comment(db, "t1", "  ")).toThrow("Comment is empty");
    expect(() => comment(db, "missing", "hi")).toThrow(
      "Comment parent not found",
    );
    // A task node shows its task's comments.
    expect(() => comment(db, taskNode.id, "hi", mindmapNodeType)).toThrow(
      "Comment parent not found",
    );
    // The central topic takes comments before its row syncs.
    comment(db, "map", "center", mindmapNodeType);
    expect(commentsOf(db, "map", mindmapNodeType)).toEqual(["center"]);
  });

  test("follow an item through conversions that replace its ID", () => {
    const db = createDB();
    const alice = db.withTraits(currentUserTrait("alice"));
    comment(alice, "t1", "a");
    comment(alice, "t1", "b");

    const note = syncDispatch(db, convertTaskToNote({ taskId: "t1" }));
    expect(commentsOf(db, "t1")).toEqual([]);
    expect(commentsOf(db, note.id, noteType)).toEqual(["a", "b"]);

    const backToTask = syncDispatch(db, convertNoteToTask({ noteId: note.id }));
    expect(commentsOf(db, backToTask.id)).toEqual(["a", "b"]);

    const template = syncDispatch(
      db,
      createTaskTemplateFromTask({
        task: selectSync(db, {
          selector: taskById,
          args: { id: backToTask.id },
        })!,
        data: { repeatRule: "FREQ=DAILY;INTERVAL=1" },
        now: 0,
      }),
    );
    expect(commentsOf(db, template.id, taskTemplateType)).toEqual(["a", "b"]);

    const fromTemplate = syncDispatch(
      db,
      createTaskFromTemplate({
        taskTemplate: selectSync(db, {
          selector: taskTemplateById,
          args: { id: template.id },
        })!,
      }),
    );
    expect(commentsOf(db, fromTemplate.id)).toEqual(["a", "b"]);
    expect(allComments(db).map((c) => c.createdBy)).toEqual(["alice", "alice"]);
  });

  test("stay with trashed items until the trash is emptied", () => {
    const db = createDB();
    comment(db, "t1", "a");

    syncDispatch(db, trashTasks({ ids: ["t1"] }));
    syncDispatch(db, restoreTrashedTasks({ ids: ["t1"] }));
    expect(commentsOf(db, "t1")).toEqual(["a"]);

    syncDispatch(db, trashTasks({ ids: ["t1"] }));
    syncDispatch(db, emptyTrash({}));
    expect(allComments(db)).toEqual([]);
  });

  test("go with items deleted for good", () => {
    const db = createDB();
    comment(db, "t1", "a");
    comment(db, "t2", "b");
    const note = syncDispatch(db, convertTaskToNote({ taskId: "t2" }));

    syncDispatch(db, deleteItemsByIds({ ids: ["t1", note.id] }));

    expect(allComments(db)).toEqual([]);
  });

  test("a topic's comments move to the item it becomes or go with it", () => {
    const db = createDB();
    syncDispatch(db, createMindmap({ id: "map" }));
    for (const id of ["a", "b", "c"]) {
      syncDispatch(
        db,
        createMindmapNode({
          mindmapId: "map",
          id,
          placement: { parentId: "map", position: "last" },
        }),
      );
      comment(db, id, `on ${id}`, mindmapNodeType);
    }
    comment(db, "map", "on center", mindmapNodeType);

    // An empty topic with comments is not discarded.
    expect(syncDispatch(db, discardEmptyMindmapTopic({ id: "a" }))).toBe(false);

    const converted = syncDispatch(
      db,
      convertMindmapNodeToTask({ id: "a", projectId: "project" }),
    );
    expect(commentsOf(db, "a", mindmapNodeType)).toEqual([]);
    expect(commentsOf(db, converted.id)).toEqual(["on a"]);

    syncDispatch(db, deleteMindmapNodes({ ids: ["b"] }));
    expect(commentsOf(db, "b", mindmapNodeType)).toEqual([]);

    syncDispatch(db, deleteMindmap({ id: "map" }));
    expect(allComments(db).map((c) => c.content)).toEqual(["on a"]);
  });

  test("backups carry comments, including those of trashed items", () => {
    const db = createDB();
    comment(db.withTraits(currentUserTrait("alice")), "t1", "**live**");
    comment(db, "t2", "trashed");
    syncDispatch(db, trashTasks({ ids: ["t2"] }));
    const backup = selectSync(db, { selector: getSpaceBackup, args: {} });
    expect(backup.comments?.[0]).not.toHaveProperty("contentDoc");

    const restored = createDB();
    syncDispatch(
      restored.withTraits(currentUserTrait("importer")),
      loadSpaceBackup({
        backup: {
          ...backup,
          comments: [
            ...backup.comments!,
            {
              id: "orphan",
              parentType: taskType,
              parentId: "missing",
              content: "dropped",
              createdAt: 0,
            },
          ],
        },
      }),
    );
    syncDispatch(restored, restoreTrashedTasks({ ids: ["t2"] }));

    expect(commentsOf(restored, "t1")).toEqual(["**live**"]);
    expect(commentsOf(restored, "t2")).toEqual(["trashed"]);
    expect(
      Object.fromEntries(
        allComments(restored).map((c) => [c.content, c.createdBy]),
      ),
    ).toEqual({ "**live**": "alice", trashed: "importer" });
  });
});
