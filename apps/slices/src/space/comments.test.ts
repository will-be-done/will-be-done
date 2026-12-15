import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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
import {
  replaceRichTextDocMarkdown,
  richTextDocToMarkdown,
  seedRichTextDoc,
} from "../common/richText";
import { registeredSpaceSyncableTables } from "./syncMap";
import {
  type CommentParentType,
  commentsTable,
  commentType,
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
  EmptyCommentError,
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
  attachmentUsages,
  createAttachment,
  deleteAttachments,
  unlinkedAttachmentIds,
} from "./attachments";
import {
  convertMindmapNodeToTask,
  createMindmap,
  createMindmapNode,
  deleteMindmap,
  deleteMindmapNodes,
  discardEmptyMindmapTopic,
  pasteMindmapNodes,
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

const insertOrphanReply = action({
  name: "insertOrphanReplyTest",
  args: {},
  handler: function* () {
    yield* insert(commentsTable, [
      {
        type: commentType,
        id: "orphan",
        parentType: taskType,
        parentId: "t1",
        content: "orphan",
        createdAt: Date.now(),
        replyToId: "deleted elsewhere",
      },
    ]);
  },
});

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
  // Test IDs sort unlike creation order, so creation times must differ.
  beforeEach(() => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => ++now);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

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

  test("comments made at the same moment list by ID", () => {
    const db = createDB();
    vi.spyOn(Date, "now").mockReturnValue(1000);
    comment(db, "t1", "b");
    comment(db, "t1", "a");
    expect(commentsOf(db, "t1")).toEqual(["a", "b"]);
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

    expect(() => comment(db, "t1", "  ")).toThrow(EmptyCommentError);
    // Non-blank text can still derive empty Markdown.
    expect(() => comment(db, "t1", "[](x)")).toThrow(EmptyCommentError);
    comment(db, "t1", "kept");
    expect(() =>
      syncDispatch(
        db,
        updateComment({ id: "kept", comment: { content: "[](x)" } }),
      ),
    ).toThrow(EmptyCommentError);
    expect(commentsOf(db, "t1")).toEqual(["kept"]);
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

    // A cut into another map rebuilds the topic; its comments follow.
    syncDispatch(db, createMindmap({ id: "map2" }));
    const [pasted] = syncDispatch(
      db,
      pasteMindmapNodes({
        mindmapId: "map2",
        ids: ["c"],
        placement: { parentId: "map2", position: "last" },
        mode: "cut",
      }),
    );
    expect(commentsOf(db, pasted!.id, mindmapNodeType)).toEqual(["on c"]);

    syncDispatch(db, deleteMindmap({ id: "map" }));
    expect(allComments(db).map((c) => c.content)).toEqual(["on a", "on c"]);
  });

  test("replies stay one level deep and go with their comment", () => {
    const db = createDB();
    const top = comment(db, "t1", "top");
    const reply = (replyToId: string, content: string, parentId = "t1") =>
      syncDispatch(
        db,
        createComment({
          parentType: taskType,
          parentId,
          content,
          id: content,
          replyToId,
        }),
      );
    expect(reply(top.id, "first reply").replyToId).toBe("top");
    // Replying to a reply answers its top-level comment.
    expect(reply("first reply", "second reply").replyToId).toBe("top");
    expect(() => reply("top", "elsewhere", "t2")).toThrow(
      "Replied comment not found",
    );
    expect(() => reply("missing", "lost")).toThrow("Replied comment not found");

    // A reply whose comment was deleted elsewhere is hidden.
    syncDispatch(db, insertOrphanReply({}));
    expect(commentsOf(db, "t1")).toEqual([
      "top",
      "first reply",
      "second reply",
    ]);

    comment(db, "t1", "other");
    syncDispatch(db, deleteComments({ ids: ["top"] }));
    expect(allComments(db).map((c) => c.id)).toEqual(["orphan", "other"]);
  });

  test("a text change marks a comment edited", () => {
    const db = createDB();
    const created = comment(db, "t1", "draft");
    expect(created.editedAt).toBeUndefined();
    const same = syncDispatch(
      db,
      updateComment({ id: "draft", comment: { content: "draft" } }),
    );
    expect(same.editedAt).toBeUndefined();
    // A doc edit that ends on the same text is kept, or later merges into
    // the editor would replay over the old doc.
    const retyped = ["dra", "draft"].reduce(
      (doc, text) => replaceRichTextDocMarkdown(doc, text, "content"),
      same.contentDoc!,
    );
    const kept = syncDispatch(
      db,
      updateComment({ id: "draft", comment: { contentDoc: retyped } }),
    );
    expect(kept.contentDoc).toBe(retyped);
    expect(kept.editedAt).toBeUndefined();
    const edited = syncDispatch(
      db,
      updateComment({ id: "draft", comment: { content: "final" } }),
    );
    expect(edited.editedAt).toBeTypeOf("number");
  });

  test("a comment lists the files its text references", () => {
    const db = createDB();
    for (const id of ["f1", "f2"]) {
      syncDispatch(
        db,
        createAttachment({
          attachment: {
            id,
            name: `${id}.png`,
            mimeType: "image/png",
            size: 3,
            sha256: "a".repeat(64),
          },
        }),
      );
    }
    const unlinked = () =>
      selectSync(db, {
        selector: unlinkedAttachmentIds,
        args: { ids: ["f1", "f2"] },
      });
    const usages = (id: string) =>
      selectSync(db, {
        selector: attachmentUsages,
        args: { attachmentIds: [id] },
      })[id]!.map((usage) => `${usage.parentType}:${usage.parentId}`);

    comment(db, "t1", "See ![f1.png](wbd-attachment:f1)");
    const id = "See ![f1.png](wbd-attachment:f1)";
    expect(unlinked()).toEqual(["f2"]);
    // Shown as used by the comment's item, not as an item file.
    expect(usages("f1")).toEqual(["task:t1"]);

    // Swapping the file in the text swaps the link.
    syncDispatch(
      db,
      updateComment({
        id,
        comment: { content: "Now ![f2.png](wbd-attachment:f2)" },
      }),
    );
    expect(unlinked()).toEqual(["f1"]);

    // Deleting the file strips it from the comment.
    comment(db, "t1", "Both ![f2.png](wbd-attachment:f2) and more");
    syncDispatch(db, deleteAttachments({ ids: ["f2"] }));
    expect(commentsOf(db, "t1").join()).not.toContain("wbd-attachment");
    const stripped = allComments(db).find(
      (c) => c.id === "Both ![f2.png](wbd-attachment:f2) and more",
    );
    expect(stripped?.editedAt).toBeTypeOf("number");

    // Deleting a comment, or its item, unlinks its files.
    syncDispatch(
      db,
      updateComment({
        id,
        comment: { content: "Again ![f1.png](wbd-attachment:f1)" },
      }),
    );
    expect(unlinked()).toEqual(["f2"]);
    syncDispatch(db, deleteItemsByIds({ ids: ["t1"] }));
    expect(unlinked()).toEqual(["f1", "f2"]);
  });

  test("backups carry comments, including those of trashed items", () => {
    const db = createDB();
    comment(db.withTraits(currentUserTrait("alice")), "t1", "**live**");
    comment(db, "t2", "trashed");
    syncDispatch(
      db,
      createComment({
        parentType: taskType,
        parentId: "t1",
        content: "reply",
        id: "reply",
        replyToId: "**live**",
      }),
    );
    syncDispatch(db, createMindmap({ id: "map" }));
    comment(db, "map", "on center", mindmapNodeType);
    syncDispatch(db, trashTasks({ ids: ["t2"] }));
    const backup = selectSync(db, { selector: getSpaceBackup, args: {} });
    expect(backup.comments?.[0]).not.toHaveProperty("contentDoc");

    const restored = createDB();
    syncDispatch(
      restored.withTraits(currentUserTrait("importer")),
      loadSpaceBackup({
        backup: {
          ...backup,
          // A central topic whose row never synced still takes comments.
          mindmapNodes: backup.mindmapNodes?.filter(({ id }) => id !== "map"),
          comments: [
            ...backup.comments!,
            {
              id: "orphan",
              parentType: taskType,
              parentId: "missing",
              content: "dropped",
              createdAt: 0,
            },
            {
              id: "orphan reply",
              parentType: taskType,
              parentId: "t1",
              content: "dropped too",
              createdAt: 0,
              replyToId: "missing",
            },
            {
              id: "cross reply",
              parentType: taskType,
              parentId: "t2",
              content: "replies on another item",
              createdAt: 0,
              replyToId: "**live**",
            },
          ],
        },
      }),
    );
    syncDispatch(restored, restoreTrashedTasks({ ids: ["t2"] }));

    expect(commentsOf(restored, "t1")).toEqual(["**live**", "reply"]);
    expect(commentsOf(restored, "t2")).toEqual(["trashed"]);
    expect(commentsOf(restored, "map", mindmapNodeType)).toEqual(["on center"]);
    expect(
      Object.fromEntries(
        allComments(restored).map((c) => [c.content, c.createdBy]),
      ),
    ).toEqual({
      "**live**": "alice",
      reply: "importer",
      trashed: "importer",
      "on center": "importer",
    });
    expect(allComments(restored).find((c) => c.id === "reply")?.replyToId).toBe(
      "**live**",
    );
  });
});
