import { describe, expect, test } from "vitest";
import {
  createAction,
  createSelector,
  DB,
  deleteRows,
  execSync,
  type HyperDB,
  insert,
  selectFrom,
  selectSync,
  SubscribableDB,
  syncDispatch,
  v,
} from "@will-be-done/hyperdb";
import { undoMiddleware } from "@will-be-done/hyperdb/undo";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { dbIdTrait } from "../traits";
import { registeredSpaceSyncableTables } from "./syncMap";
import {
  attachmentBackgroundType,
  attachmentsTable,
  itemAttachmentsTable,
  itemAttachmentType,
  mindmapNodesTable,
  mindmapNodeType,
  notesTable,
  noteType,
  projectSectionsTable,
  projectSectionType,
  tasksTable,
  taskTemplatesTable,
  taskType,
  type AttachmentParentType,
  type Task,
  type TaskTemplate,
} from "./tables";
import {
  BackgroundOwnerNotFoundError,
  InvalidBackgroundError,
  attachmentSiblings,
  attachmentUsages,
  attachToItem,
  createAttachment,
  deleteAttachments,
  itemAttachments,
  background,
  backgroundAttachmentIds,
  dailyBackgroundAttachmentId,
  mindmapBackgroundParentId,
  projectBackgroundParentId,
  timelineBackgroundParentId,
  removeItemAttachment,
  setBackground,
  setBackgroundPanelOpacity,
  setItemCoverAttachment,
  setAttachmentImageSize,
} from "./attachments";
import { createTask, trashTasks, updateTask } from "./tasks";
import { convertTaskToNote, updateNote } from "./notes";
import { emptyTrash, restoreTrashedTasks } from "./trash";
import {
  createTaskTemplate,
  generateTasksForTemplate,
  updateTemplate,
} from "./taskTemplates";
import { getSpaceBackup, loadSpaceBackup } from "./backup";
import { presetBackgroundAttachmentId } from "./presetBackgrounds";
import { setDefaultBackgrounds } from "./defaultBackgrounds";
import { migratePresetBackgroundFiles } from "./attachments";
import { spaceMigrationsTable } from "./tables";
import { insertItemCopies } from "./selection";
import { deleteItemsByIds } from "./items";
import {
  createInboxIfNotExists,
  createProject,
  deleteProjects,
} from "./projects";
import {
  convertMindmapNodeToNote,
  convertMindmapNodeToTopic,
  createMindmap,
  createMindmapNode,
  deleteMindmap,
  deleteMindmapNodes,
  discardEmptyMindmapTopic,
  pasteMindmapNodes,
  updateMindmapNode,
} from "./mindmaps";

const action = createAction();
const selector = createSelector();

const sha256 = "a".repeat(64);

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
  name: "seedAttachmentTest",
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

const dropLinks = action({
  name: "dropLinksAttachmentTest",
  args: {},
  handler: function* () {
    const links = yield* selectFrom(itemAttachmentsTable, "byIds");
    yield* deleteRows(
      itemAttachmentsTable,
      links.map((link) => link.id),
    );
  },
});

const dropTopicRow = action({
  name: "dropTopicRowAttachmentTest",
  args: { id: v.string() },
  handler: function* ({ id }) {
    yield* deleteRows(mindmapNodesTable, [id]);
  },
});

const insertNote = action({
  name: "insertNoteAttachmentTest",
  args: { id: v.string() },
  handler: function* ({ id }) {
    yield* insert(notesTable, [
      {
        type: noteType,
        id,
        title: "",
        projectSectionId: "section",
        orderToken: "b",
        createdAt: 0,
      },
    ]);
  },
});

// As a later version would write it: this one shows no backgrounds.
const insertBackgroundLink = action({
  name: "insertBackgroundLinkAttachmentTest",
  args: { attachmentId: v.string() },
  handler: function* ({ attachmentId }) {
    yield* insert(itemAttachmentsTable, [
      {
        type: itemAttachmentType,
        id: "background",
        attachmentId,
        parentType: attachmentBackgroundType,
        parentId: "project:p1",
        orderToken: "a",
        createdAt: 0,
      },
    ]);
  },
});

const insertTemplate = action({
  name: "insertTemplateAttachmentTest",
  args: {},
  handler: function* () {
    const day = 24 * 60 * 60 * 1000;
    const template: TaskTemplate = {
      type: "template",
      id: "template",
      title: "Weekly report",
      orderToken: "a3",
      repeatRule: "FREQ=DAILY;INTERVAL=1",
      repeatRuleDtStart: Date.UTC(2026, 0, 1),
      createdAt: Date.UTC(2026, 0, 1),
      lastGeneratedAt: Date.UTC(2026, 0, 1) + day / 2,
      projectSectionId: "section",
    };
    yield* insert(taskTemplatesTable, [template]);
  },
});

const copyTask = action({
  name: "copyTaskAttachmentTest",
  args: { id: v.string() },
  handler: function* ({ id }) {
    const original = yield* selectFrom(tasksTable, "byId")
      .where((q) => q.eq("id", id))
      .first();
    return [...(yield* insertItemCopies([original!])).values()];
  },
});

const rows = selector({
  name: "rowsAttachmentTest",
  args: {},
  handler: function* () {
    return {
      attachments: yield* selectFrom(attachmentsTable, "byIds"),
      links: yield* selectFrom(itemAttachmentsTable, "byIds"),
      tasks: yield* selectFrom(tasksTable, "byIds"),
      notes: yield* selectFrom(notesTable, "byIds"),
      templates: yield* selectFrom(taskTemplatesTable, "byIds"),
      nodes: yield* selectFrom(mindmapNodesTable, "byIds"),
    };
  },
});

function createDB() {
  const db = new DB(new BptreeInmemDriver(), {
    traits: [dbIdTrait("space", "a0000000-0000-4000-8000-000000000001")],
  });
  execSync(
    db.loadTables([...registeredSpaceSyncableTables, spaceMigrationsTable]),
  );
  syncDispatch(db, seed({}));
  return db;
}

const read = (db: HyperDB) => selectSync(db, { selector: rows, args: {} });

const listOf = (
  db: HyperDB,
  parentId: string,
  parentType: AttachmentParentType = taskType,
) =>
  selectSync(db, {
    selector: itemAttachments,
    args: { parentType, parentId },
  }).map(({ attachment }) => attachment.id);

function addFile(db: HyperDB, id: string, parentId?: string) {
  return syncDispatch(
    db,
    createAttachment({
      attachment: {
        id,
        name: `${id}.png`,
        mimeType: "image/png",
        size: 3,
        sha256,
      },
      ...(parentId ? { parent: { parentType: taskType, parentId } } : {}),
    }),
  );
}

const attachmentIdOf = (
  current: { kind: string; attachment?: { id: string } } | undefined,
) => current?.attachment?.id;

describe("attachments", () => {
  test.each([
    "createTask",
    "updateTask",
    "createTaskTemplate",
    "updateTemplate",
    "updateNote",
    "updateMindmapNode",
  ] as const)(
    "%s validates explicit covers after linking inline images",
    (method) => {
      const db = createDB();
      syncDispatch(db, insertTemplate({}));
      syncDispatch(db, insertNote({ id: "note" }));
      syncDispatch(db, createMindmap({ id: "map" }));
      addFile(db, "image");
      syncDispatch(
        db,
        createAttachment({
          attachment: {
            id: "text",
            name: "text.txt",
            mimeType: "text/plain",
            size: 1,
            sha256,
          },
        }),
      );
      const write = (coverAttachmentId: string | null, content?: string) => {
        const fields = {
          coverAttachmentId,
          ...(content === undefined ? {} : { content }),
        };
        switch (method) {
          case "createTask":
            return syncDispatch(
              db,
              createTask({
                task: {
                  ...fields,
                  id: "created-task",
                  projectSectionId: "section",
                  orderToken: "c",
                },
              }),
            );
          case "createTaskTemplate":
            return syncDispatch(
              db,
              createTaskTemplate({
                now: 0,
                template: {
                  ...fields,
                  id: "created-template",
                  projectSectionId: "section",
                  orderToken: "c",
                },
              }),
            );
          case "updateTask":
            return syncDispatch(db, updateTask({ id: "t1", task: fields }));
          case "updateTemplate":
            return syncDispatch(
              db,
              updateTemplate({ id: "template", template: fields }),
            );
          case "updateNote":
            return syncDispatch(db, updateNote({ id: "note", note: fields }));
          case "updateMindmapNode":
            return syncDispatch(
              db,
              updateMindmapNode({
                id: "map",
                node: {
                  coverAttachmentId,
                  ...(content === undefined ? {} : { title: content }),
                },
              }),
            );
        }
      };
      expect(() => write("missing")).toThrow(
        "Cover must be an image attachment",
      );
      expect(() => write("text", "[text](wbd-attachment:text)")).toThrow(
        "Cover must be an image attachment",
      );
      expect(() => write("image")).toThrow(
        "Cover attachment is not linked to this item",
      );
      expect(() =>
        write("image", "![image](wbd-attachment:image)"),
      ).not.toThrow();
    },
  );

  test.each(["task", "template", "note", "mindmapNode"] as const)(
    "backups preserve selected, cleared, and unset %s covers",
    (parentType) => {
      for (const attachmentId of ["image", null, undefined]) {
        const db = createDB();
        const parentId = parentType === "task" ? "t1" : parentType;
        if (parentType === "template") syncDispatch(db, insertTemplate({}));
        if (parentType === "note")
          syncDispatch(db, insertNote({ id: parentId }));
        if (parentType === "mindmapNode")
          syncDispatch(db, createMindmap({ id: parentId }));
        addFile(db, "image");
        syncDispatch(
          db,
          attachToItem({ attachmentId: "image", parentType, parentId }),
        );
        if (attachmentId !== undefined) {
          syncDispatch(
            db,
            setItemCoverAttachment({ parentType, parentId, attachmentId }),
          );
        }

        const backup = selectSync(db, { selector: getSpaceBackup, args: {} });
        const restored = createDB();
        syncDispatch(restored, loadSpaceBackup({ backup }));
        const state = read(restored);
        const items =
          parentType === "task"
            ? state.tasks
            : parentType === "note"
              ? state.notes
              : parentType === "mindmapNode"
                ? state.nodes
                : state.templates;
        const item = items.find(({ id }) => id === parentId)!;
        expect(item.coverAttachmentId).toBe(attachmentId);
        if (attachmentId === undefined)
          expect(item).not.toHaveProperty("coverAttachmentId");
      }
    },
  );

  test("rejects files over 50 MB", () => {
    const db = createDB();
    expect(() =>
      syncDispatch(
        db,
        createAttachment({
          attachment: {
            name: "big.bin",
            mimeType: "application/octet-stream",
            size: 50 * 1024 * 1024 + 1,
            sha256,
          },
        }),
      ),
    ).toThrow("50 MB");
  });

  test("rejects IDs that inline references cannot name", () => {
    const db = createDB();
    expect(() => addFile(db, "a.b")).toThrow("ID");
  });

  test("an inline reference lists the file under the item", () => {
    const db = createDB();
    addFile(db, "f1");

    syncDispatch(
      db,
      updateTask({
        id: "t1",
        task: { content: "See ![f1.png](wbd-attachment:f1)" },
      }),
    );
    syncDispatch(
      db,
      updateTask({ id: "t1", task: { content: "Again wbd-attachment:f1" } }),
    );
    syncDispatch(
      db,
      updateTask({
        id: "t2",
        task: { content: "![gone](wbd-attachment:missing)" },
      }),
    );
    addFile(db, "f2");
    syncDispatch(
      db,
      updateTask({
        id: "t2",
        task: { title: "Fix ![f2.png](wbd-attachment:f2)" },
      }),
    );

    expect(listOf(db, "t1")).toEqual(["f1"]);
    expect(listOf(db, "t2")).toEqual(["f2"]);
  });

  test("the first inline image becomes the cover until the user clears it", () => {
    const db = createDB();
    addFile(db, "f1");
    addFile(db, "f2");

    syncDispatch(
      db,
      updateTask({
        id: "t1",
        task: { content: "![f1](wbd-attachment:f1)" },
      }),
    );
    expect(
      read(db).tasks.find((task) => task.id === "t1")?.coverAttachmentId,
    ).toBe("f1");

    syncDispatch(
      db,
      setItemCoverAttachment({
        parentType: taskType,
        parentId: "t1",
        attachmentId: null,
      }),
    );
    syncDispatch(
      db,
      updateTask({
        id: "t1",
        task: {
          content: "![f1](wbd-attachment:f1) ![f2](wbd-attachment:f2)",
        },
      }),
    );
    expect(
      read(db).tasks.find((task) => task.id === "t1")?.coverAttachmentId,
    ).toBeNull();

    syncDispatch(
      db,
      setItemCoverAttachment({
        parentType: taskType,
        parentId: "t1",
        attachmentId: "f2",
      }),
    );
    const f2Link = selectSync(db, {
      selector: itemAttachments,
      args: { parentType: taskType, parentId: "t1" },
    }).find(({ attachment }) => attachment.id === "f2")!.link;
    syncDispatch(db, removeItemAttachment({ id: f2Link.id }));
    expect(
      read(db).tasks.find((task) => task.id === "t1")?.coverAttachmentId,
    ).toBeNull();
  });

  // The server deletes files left unlisted once replicas have settled, so a
  // replica never deletes one another replica has just listed.
  test("removing from an item strips inline references and keeps the file", () => {
    const db = createDB();
    const { link } = addFile(db, "f1", "t1");
    syncDispatch(
      db,
      updateTask({
        id: "t1",
        task: {
          title: "Fix ![f1.png](wbd-attachment:f1) now",
          content: "Before ![f1.png](wbd-attachment:f1) after",
        },
      }),
    );
    syncDispatch(
      db,
      attachToItem({
        attachmentId: "f1",
        parentType: taskType,
        parentId: "t2",
      }),
    );

    syncDispatch(db, removeItemAttachment({ id: link!.id }));

    let state = read(db);
    expect(state.tasks.find((t) => t.id === "t1")).toMatchObject({
      title: "Fix  now",
      content: "Before  after",
    });
    expect(state.attachments.map((a) => a.id)).toEqual(["f1"]);

    const [{ link: other }] = selectSync(db, {
      selector: itemAttachments,
      args: { parentType: taskType, parentId: "t2" },
    });
    syncDispatch(db, removeItemAttachment({ id: other!.id }));

    state = read(db);
    expect(state.attachments.map((a) => a.id)).toEqual(["f1"]);
    expect(state.links).toEqual([]);
  });

  test("deleting a file removes it from every item and description", () => {
    const db = createDB();
    addFile(db, "f1", "t1");
    syncDispatch(
      db,
      updateTask({
        id: "t2",
        task: { content: "Start ![x](wbd-attachment:f1) end" },
      }),
    );

    syncDispatch(db, deleteAttachments({ ids: ["f1"] }));

    const state = read(db);
    expect(state.attachments).toEqual([]);
    expect(state.links).toEqual([]);
    expect(state.tasks.find((t) => t.id === "t2")?.content).toBe("Start  end");
  });

  test("converting a task to a note keeps its files", () => {
    const db = createDB();
    addFile(db, "f1", "t1");
    syncDispatch(
      db,
      setItemCoverAttachment({
        parentType: taskType,
        parentId: "t1",
        attachmentId: "f1",
      }),
    );

    const note = syncDispatch(db, convertTaskToNote({ taskId: "t1" }));

    expect(listOf(db, note.id, "note")).toEqual(["f1"]);
    expect(note.coverAttachmentId).toBe("f1");
    expect(read(db).attachments.map((a) => a.id)).toEqual(["f1"]);
  });

  test("copied items list the same files", () => {
    const db = createDB();
    addFile(db, "f1", "t1");
    syncDispatch(
      db,
      setItemCoverAttachment({
        parentType: taskType,
        parentId: "t1",
        attachmentId: "f1",
      }),
    );

    const [copy] = syncDispatch(db, copyTask({ id: "t1" }));

    expect(listOf(db, copy!.id)).toEqual(["f1"]);
    expect(copy!.coverAttachmentId).toBe("f1");
    expect(listOf(db, "t1")).toEqual(["f1"]);
  });

  test("a topic's files follow it through copies, conversions, and removal", () => {
    const db = createDB();
    syncDispatch(db, createMindmap({ id: "map" }));
    const topic = { parentType: mindmapNodeType, parentId: "a" } as const;
    syncDispatch(
      db,
      createMindmapNode({
        mindmapId: "map",
        id: "a",
        title: "Topic",
        placement: { parentId: "map", position: "last" },
      }),
    );
    const taskNode = syncDispatch(
      db,
      createMindmapNode({
        mindmapId: "map",
        taskId: "t1",
        placement: { parentId: "map", position: "last" },
      }),
    );
    addFile(db, "f1");
    syncDispatch(db, attachToItem({ attachmentId: "f1", ...topic }));
    syncDispatch(db, setItemCoverAttachment({ ...topic, attachmentId: "f1" }));
    // A task node shows its task's files.
    expect(() =>
      syncDispatch(
        db,
        attachToItem({
          attachmentId: "f1",
          parentType: mindmapNodeType,
          parentId: taskNode.id,
        }),
      ),
    ).toThrow("Attachment parent not found");

    const [copy] = syncDispatch(
      db,
      pasteMindmapNodes({
        mindmapId: "map",
        ids: ["a", taskNode.id],
        placement: { parentId: "map", position: "last" },
        mode: "copy",
      }),
    );
    expect(listOf(db, copy!.id, mindmapNodeType)).toEqual(["f1"]);
    expect(copy!.coverAttachmentId).toBe("f1");
    expect(
      selectSync(db, {
        selector: attachmentUsages,
        args: { attachmentIds: ["f1"] },
      }).f1,
    ).toContainEqual({
      parentType: mindmapNodeType,
      parentId: "a",
      title: "Topic",
      trashed: false,
      mindmapId: "map",
    });

    const note = syncDispatch(
      db,
      convertMindmapNodeToNote({ id: "a", projectId: "project" }),
    );
    expect(listOf(db, note.id, noteType)).toEqual(["f1"]);
    expect(note.coverAttachmentId).toBe("f1");
    expect(listOf(db, "a", mindmapNodeType)).toEqual([]);
    expect(read(db).nodes.find(({ id }) => id === "a")).not.toHaveProperty(
      "coverAttachmentId",
    );

    // Unlinking keeps the files on both.
    const unlinked = syncDispatch(db, convertMindmapNodeToTopic({ id: "a" }));
    expect(unlinked.coverAttachmentId).toBe("f1");
    expect(listOf(db, "a", mindmapNodeType)).toEqual(["f1"]);
    expect(listOf(db, note.id, noteType)).toEqual(["f1"]);

    syncDispatch(db, deleteMindmapNodes({ ids: [copy!.id] }));
    expect(listOf(db, copy!.id, mindmapNodeType)).toEqual([]);
    syncDispatch(db, deleteMindmap({ id: "map" }));
    expect(read(db).links.map((link) => link.parentId)).toEqual([note.id]);
    expect(read(db).attachments.map((a) => a.id)).toEqual(["f1"]);
  });

  test("a cover that lost its link converts either way, without the cover", () => {
    const db = createDB();
    syncDispatch(db, createMindmap({ id: "map" }));
    const topic = { parentType: mindmapNodeType, parentId: "a" } as const;
    syncDispatch(
      db,
      createMindmapNode({
        mindmapId: "map",
        id: "a",
        title: "Topic",
        placement: { parentId: "map", position: "last" },
      }),
    );
    addFile(db, "f1");
    syncDispatch(db, attachToItem({ attachmentId: "f1", ...topic }));
    syncDispatch(db, setItemCoverAttachment({ ...topic, attachmentId: "f1" }));
    // As when another device's removal of the link merges in.
    syncDispatch(db, dropLinks({}));

    const note = syncDispatch(
      db,
      convertMindmapNodeToNote({ id: "a", projectId: "project" }),
    );
    expect(note).not.toHaveProperty("coverAttachmentId");

    const item = { parentType: noteType, parentId: note.id } as const;
    syncDispatch(db, attachToItem({ attachmentId: "f1", ...item }));
    syncDispatch(db, setItemCoverAttachment({ ...item, attachmentId: "f1" }));
    syncDispatch(db, dropLinks({}));

    const unlinked = syncDispatch(db, convertMindmapNodeToTopic({ id: "a" }));
    expect(unlinked).not.toHaveProperty("coverAttachmentId");
  });

  test("a file listed on a topic removed elsewhere is unused, not in trash", () => {
    const db = createDB();
    syncDispatch(db, createMindmap({ id: "map" }));
    syncDispatch(
      db,
      createMindmapNode({
        mindmapId: "map",
        id: "a",
        title: "Topic",
        placement: { parentId: "map", position: "last" },
      }),
    );
    addFile(db, "f1");
    syncDispatch(
      db,
      attachToItem({
        attachmentId: "f1",
        parentType: mindmapNodeType,
        parentId: "a",
      }),
    );
    // Another device's removal merges in without this device's new link.
    syncDispatch(db, dropTopicRow({ id: "a" }));

    expect(
      selectSync(db, {
        selector: attachmentUsages,
        args: { attachmentIds: ["f1"] },
      }).f1,
    ).toEqual([]);
  });

  test("the central topic takes files before its row syncs", () => {
    const db = createDB();
    syncDispatch(db, createMindmap({ id: "map" }));
    syncDispatch(db, dropTopicRow({ id: "map" }));
    addFile(db, "f1");
    const center = { parentType: mindmapNodeType, parentId: "map" } as const;

    syncDispatch(db, attachToItem({ attachmentId: "f1", ...center }));
    expect(
      selectSync(db, {
        selector: attachmentUsages,
        args: { attachmentIds: ["f1"] },
      }).f1,
    ).toMatchObject([{ parentId: "map", mindmapId: "map" }]);
    syncDispatch(db, setItemCoverAttachment({ ...center, attachmentId: "f1" }));
    expect(read(db).nodes.find(({ id }) => id === "map")).toMatchObject({
      coverAttachmentId: "f1",
    });

    syncDispatch(db, dropTopicRow({ id: "map" }));
    syncDispatch(db, deleteMindmap({ id: "map" }));
    expect(read(db).links).toEqual([]);
  });

  test("a cleared topic that lists a file is kept", () => {
    const db = createDB();
    syncDispatch(db, createMindmap({ id: "map" }));
    syncDispatch(
      db,
      createMindmapNode({
        mindmapId: "map",
        id: "a",
        placement: { parentId: "map", position: "last" },
      }),
    );
    addFile(db, "f1");
    syncDispatch(
      db,
      attachToItem({
        attachmentId: "f1",
        parentType: mindmapNodeType,
        parentId: "a",
      }),
    );

    expect(syncDispatch(db, discardEmptyMindmapTopic({ id: "a" }))).toBe(false);
  });

  test("trash keeps links until it is emptied", () => {
    const db = createDB();
    addFile(db, "f1", "t1");

    syncDispatch(db, trashTasks({ ids: ["t1"] }));
    expect(
      selectSync(db, {
        selector: attachmentUsages,
        args: { attachmentIds: ["f1"] },
      }).f1,
    ).toEqual([
      { parentType: taskType, parentId: "t1", title: "", trashed: true },
    ]);

    syncDispatch(db, restoreTrashedTasks({ ids: ["t1"] }));
    expect(listOf(db, "t1")).toEqual(["f1"]);

    // A note sharing the task's ID keeps its own links.
    syncDispatch(db, insertNote({ id: "t1" }));
    syncDispatch(
      db,
      attachToItem({
        attachmentId: "f1",
        parentType: noteType,
        parentId: "t1",
      }),
    );
    syncDispatch(db, trashTasks({ ids: ["t1"] }));
    syncDispatch(db, emptyTrash({}));
    expect(read(db).attachments.map((a) => a.id)).toEqual(["f1"]);
    expect(listOf(db, "t1")).toEqual([]);
    expect(listOf(db, "t1", noteType)).toEqual(["f1"]);
  });

  test("deleting a file removes it from items in the trash", () => {
    const db = createDB();
    addFile(db, "f1", "t1");
    syncDispatch(
      db,
      updateTask({
        id: "t1",
        task: { content: "Start ![x](wbd-attachment:f1) end" },
      }),
    );
    syncDispatch(db, trashTasks({ ids: ["t1"] }));

    syncDispatch(db, deleteAttachments({ ids: ["f1"] }));
    syncDispatch(db, restoreTrashedTasks({ ids: ["t1"] }));

    expect(read(db).tasks.find((t) => t.id === "t1")?.content).toBe(
      "Start  end",
    );
    expect(
      read(db).tasks.find((t) => t.id === "t1")?.coverAttachmentId,
    ).toBeNull();
    expect(listOf(db, "t1")).toEqual([]);
  });

  test("generated tasks list their template's files", () => {
    const db = createDB();
    syncDispatch(db, insertTemplate({}));
    addFile(db, "f1");
    syncDispatch(
      db,
      attachToItem({
        attachmentId: "f1",
        parentType: "template",
        parentId: "template",
      }),
    );
    syncDispatch(
      db,
      setItemCoverAttachment({
        parentType: "template",
        parentId: "template",
        attachmentId: "f1",
      }),
    );

    syncDispatch(
      db,
      generateTasksForTemplate({
        templateId: "template",
        toDate: Date.UTC(2026, 0, 3),
      }),
    );

    const generated = read(db).tasks.filter((t) => t.templateId);
    expect(generated.length).toBeGreaterThan(0);
    for (const task of generated) {
      expect(listOf(db, task.id)).toEqual(["f1"]);
      expect(task.coverAttachmentId).toBe("f1");
    }
    const usages = selectSync(db, {
      selector: attachmentUsages,
      args: { attachmentIds: ["f1"] },
    }).f1;
    expect(usages).toHaveLength(generated.length + 1);
  });

  test("replicas linking the same file to an item create the same link", () => {
    const generate = () => {
      const db = createDB();
      syncDispatch(db, insertTemplate({}));
      addFile(db, "f1");
      syncDispatch(
        db,
        attachToItem({
          attachmentId: "f1",
          parentType: "template",
          parentId: "template",
        }),
      );
      syncDispatch(
        db,
        generateTasksForTemplate({
          templateId: "template",
          toDate: Date.UTC(2026, 0, 3),
        }),
      );
      syncDispatch(
        db,
        updateTask({ id: "t1", task: { content: "![f1](wbd-attachment:f1)" } }),
      );
      return read(db)
        .links.filter((link) => link.parentType === taskType)
        .map((link) => link.id)
        .sort();
    };

    const ids = generate();
    expect(ids.length).toBeGreaterThan(0);
    expect(generate()).toEqual(ids);
  });

  test("deleting items for good removes their links", () => {
    const db = createDB();
    addFile(db, "f1", "t1");
    addFile(db, "f2", "t2");
    const note = syncDispatch(db, convertTaskToNote({ taskId: "t2" }));

    syncDispatch(db, deleteItemsByIds({ ids: ["t1", note!.id] }));

    expect(read(db).links).toEqual([]);
  });

  test("backups carry files and their links", () => {
    const db = createDB();
    addFile(db, "f1", "t1");
    addFile(db, "f2", "t2");
    syncDispatch(db, trashTasks({ ids: ["t2"] }));
    const backup = selectSync(db, { selector: getSpaceBackup, args: {} });

    const restored = createDB();
    syncDispatch(restored, loadSpaceBackup({ backup }));
    syncDispatch(restored, restoreTrashedTasks({ ids: ["t2"] }));

    expect(
      read(restored)
        .attachments.map((a) => a.id)
        .sort(),
    ).toEqual(["f1", "f2"]);
    expect(listOf(restored, "t1")).toEqual(["f1"]);
    expect(listOf(restored, "t2")).toEqual(["f2"]);
  });

  test("backups skip file rows a client could not have written", () => {
    const db = createDB();
    addFile(db, "f1", "t1");
    const backup = selectSync(db, { selector: getSpaceBackup, args: {} });
    const [valid] = backup.attachments!;
    backup.attachments!.push(
      { ...valid!, id: "a.b" },
      { ...valid!, id: "bad-sha", sha256: "not hex" },
      { ...valid!, id: "too-big", size: 50 * 1024 * 1024 + 1 },
      { ...valid!, id: "fraction", size: 1.5 },
    );
    const [link] = backup.itemAttachments!;
    backup.itemAttachments!.push({ ...link!, id: "l2", attachmentId: "a.b" });

    const restored = createDB();
    syncDispatch(restored, loadSpaceBackup({ backup }));

    expect(read(restored).attachments.map((a) => a.id)).toEqual(["f1"]);
    expect(read(restored).links.map((l) => l.attachmentId)).toEqual(["f1"]);
  });

  test("an image's size is filled in once and survives backups", () => {
    const db = createDB();
    syncDispatch(
      db,
      createAttachment({
        attachment: {
          id: "sized",
          name: "sized.png",
          mimeType: "image/png",
          size: 3,
          sha256,
          width: 640,
          height: 480,
        },
      }),
    );
    addFile(db, "unsized");
    const setSize = (id: string, width: number, height: number) =>
      syncDispatch(db, setAttachmentImageSize({ id, width, height }));

    setSize("sized", 1, 1);
    setSize("unsized", 100, 50);
    setSize("unsized", 1, 1);
    expect(() => setSize("missing", 1, 1)).not.toThrow();
    addFile(db, "bad");
    expect(() => setSize("bad", 0, 10)).toThrow("width");
    expect(() => setSize("bad", 10, 2 ** 53)).toThrow("height");
    const sizes = (target: HyperDB) =>
      Object.fromEntries(
        read(target).attachments.map((a) => [a.id, [a.width, a.height]]),
      );
    expect(sizes(db)).toEqual({
      sized: [640, 480],
      unsized: [100, 50],
      bad: [undefined, undefined],
    });

    const restored = createDB();
    syncDispatch(
      restored,
      loadSpaceBackup({
        backup: selectSync(db, { selector: getSpaceBackup, args: {} }),
      }),
    );
    expect(sizes(restored)).toEqual(sizes(db));
  });

  test("backups keep files whose size is invalid, without the size", () => {
    const db = createDB();
    addFile(db, "f1", "t1");
    const backup = selectSync(db, { selector: getSpaceBackup, args: {} });
    const [valid] = backup.attachments!;
    backup.attachments!.push(
      { ...valid!, id: "half-size", width: 10 },
      { ...valid!, id: "unsafe", width: 2 ** 53, height: 10 },
    );

    const restored = createDB();
    syncDispatch(restored, loadSpaceBackup({ backup }));

    expect(
      read(restored).attachments.map((a) => [a.id, a.width, a.height]),
    ).toEqual([
      ["f1", undefined, undefined],
      ["half-size", undefined, undefined],
      ["unsafe", undefined, undefined],
    ]);
    expect(listOf(restored, "t1")).toEqual(["f1"]);
  });

  test("a file's siblings are the files of the item listing it", () => {
    const db = createDB();
    addFile(db, "f1", "t1");
    addFile(db, "f2", "t1");
    addFile(db, "f3", "t2");
    addFile(db, "bg");
    syncDispatch(db, insertBackgroundLink({ attachmentId: "bg" }));
    const siblings = (attachmentId: string) =>
      selectSync(db, {
        selector: attachmentSiblings,
        args: { attachmentId },
      }).map((attachment) => attachment.id);

    expect(siblings("f2")).toEqual(["f1", "f2"]);
    expect(siblings("f3")).toEqual(["f3"]);
    expect(siblings("bg")).toEqual([]);
  });

  test("files used as backgrounds stay listed", () => {
    const db = createDB();
    addFile(db, "f1");
    syncDispatch(db, insertBackgroundLink({ attachmentId: "f1" }));

    expect(
      selectSync(db, {
        selector: attachmentUsages,
        args: { attachmentIds: ["f1"] },
      }).f1,
    ).toEqual([
      {
        parentType: attachmentBackgroundType,
        parentId: "project:p1",
        title: "",
        trashed: false,
      },
    ]);

    // A backup holding one still loads; the link goes with its owner.
    const backup = selectSync(db, { selector: getSpaceBackup, args: {} });
    expect(backup.itemAttachments).toHaveLength(1);
    const restored = createDB();
    syncDispatch(restored, loadSpaceBackup({ backup }));
    expect(read(restored).attachments.map((a) => a.id)).toEqual(["f1"]);

    syncDispatch(db, deleteAttachments({ ids: ["f1"] }));
    expect(read(db).links).toEqual([]);
  });

  test("a background ID is the image its surface shows", () => {
    const db = createDB();
    const idOf = () =>
      selectSync(db, {
        selector: backgroundAttachmentIds,
        args: { parentIds: ["project:p1"] },
      })["project:p1"];

    // A link can outlive its file when another device deleted it.
    syncDispatch(db, insertBackgroundLink({ attachmentId: "gone" }));
    expect(idOf()).toBeNull();

    syncDispatch(
      db,
      createAttachment({
        attachment: {
          id: "gone",
          name: "gone.txt",
          mimeType: "text/plain",
          size: 3,
          sha256,
        },
      }),
    );
    expect(idOf()).toBeNull();
  });

  test("a surface's background is its last background link", () => {
    const db = createDB();
    const project = syncDispatch(
      db,
      createProject({ project: { title: "P" }, position: "append" }),
    );
    const parentId = projectBackgroundParentId(project.id);
    const backgroundOf = (target: HyperDB, id: string) =>
      attachmentIdOf(
        selectSync(target, { selector: background, args: { parentId: id } }),
      );
    const set = (id: string, attachmentId: string | null) =>
      syncDispatch(db, setBackground({ parentId: id, attachmentId }));
    addFile(db, "f1");
    addFile(db, "f2");

    set(parentId, "f1");
    expect(backgroundOf(db, parentId)).toBe("f1");
    set(parentId, "f2");
    expect(backgroundOf(db, parentId)).toBe("f2");
    expect(read(db).links.map((link) => link.attachmentId)).toEqual(["f2"]);

    // Deleting the file removes the background with it.
    syncDispatch(db, deleteAttachments({ ids: ["f2"] }));
    expect(backgroundOf(db, parentId)).toBeUndefined();

    set(parentId, "f1");
    set(parentId, null);
    expect(backgroundOf(db, parentId)).toBeUndefined();
    expect(read(db).links).toEqual([]);

    expect(() => set(projectBackgroundParentId("missing"), "f1")).toThrow(
      BackgroundOwnerNotFoundError,
    );
    expect(() => set("calendar", "f1")).toThrow(BackgroundOwnerNotFoundError);
  });

  test("the timeline can show the photo of the day, and only the timeline", () => {
    const db = createDB();
    const project = syncDispatch(
      db,
      createProject({ project: { title: "P" }, position: "append" }),
    );
    const timeline = () =>
      selectSync(db, {
        selector: background,
        args: { parentId: timelineBackgroundParentId },
      });
    const set = (attachmentId: string | null) =>
      syncDispatch(
        db,
        setBackground({ parentId: timelineBackgroundParentId, attachmentId }),
      );
    addFile(db, "f1");

    set(dailyBackgroundAttachmentId);
    expect(timeline()).toEqual({ kind: "daily", panelOpacity: undefined });
    syncDispatch(
      db,
      setBackgroundPanelOpacity({
        parentId: timelineBackgroundParentId,
        panelOpacity: 0.5,
      }),
    );
    set("f1");
    expect(attachmentIdOf(timeline())).toBe("f1");
    expect(timeline()?.panelOpacity).toBe(0.5);
    set(dailyBackgroundAttachmentId);
    expect(timeline()).toEqual({ kind: "daily", panelOpacity: 0.5 });

    const backup = selectSync(db, { selector: getSpaceBackup, args: {} });
    const restored = new DB(new BptreeInmemDriver(), {
      traits: [dbIdTrait("space", "b0000000-0000-4000-8000-000000000003")],
    });
    execSync(restored.loadTables(registeredSpaceSyncableTables));
    syncDispatch(restored, loadSpaceBackup({ backup }));
    expect(
      selectSync(restored, {
        selector: background,
        args: { parentId: timelineBackgroundParentId },
      }),
    ).toEqual({ kind: "daily", panelOpacity: 0.5 });

    set(null);
    expect(timeline()).toBeUndefined();
    expect(() =>
      syncDispatch(
        db,
        setBackground({
          parentId: projectBackgroundParentId(project.id),
          attachmentId: dailyBackgroundAttachmentId,
        }),
      ),
    ).toThrow(InvalidBackgroundError);
  });

  test("any surface can show a preset by ID, and backups keep it", () => {
    const db = createDB();
    const inbox = syncDispatch(db, createInboxIfNotExists({}));
    const parentId = projectBackgroundParentId(inbox.id);
    const wave = presetBackgroundAttachmentId("vYc1k5x_f7I");

    syncDispatch(db, setBackground({ parentId, attachmentId: wave }));
    expect(
      selectSync(db, { selector: background, args: { parentId } }),
    ).toMatchObject({ kind: "preset", preset: { id: "vYc1k5x_f7I" } });
    expect(
      selectSync(db, {
        selector: backgroundAttachmentIds,
        args: { parentIds: [parentId] },
      })[parentId],
    ).toBe(wave);
    expect(() =>
      syncDispatch(
        db,
        setBackground({ parentId, attachmentId: "preset:unknown" }),
      ),
    ).toThrow(InvalidBackgroundError);

    const backup = selectSync(db, { selector: getSpaceBackup, args: {} });
    const restored = new DB(new BptreeInmemDriver(), {
      traits: [dbIdTrait("space", "b0000000-0000-4000-8000-000000000004")],
    });
    execSync(restored.loadTables(registeredSpaceSyncableTables));
    syncDispatch(restored, loadSpaceBackup({ backup }));
    const restoredInbox = syncDispatch(restored, createInboxIfNotExists({}));
    expect(
      selectSync(restored, {
        selector: background,
        args: { parentId: projectBackgroundParentId(restoredInbox.id) },
      }),
    ).toMatchObject({ kind: "preset", preset: { id: "vYc1k5x_f7I" } });
  });

  test("backgrounds showing an uploaded preset move to its preset ID once", () => {
    const db = createDB();
    const inbox = syncDispatch(db, createInboxIfNotExists({}));
    const inboxParent = projectBackgroundParentId(inbox.id);
    syncDispatch(
      db,
      createAttachment({
        attachment: {
          id: "wave",
          name: "Photo by Joachim Lesne on Unsplash (vYc1k5x_f7I).webp",
          mimeType: "image/webp",
          size: 3,
          sha256,
        },
      }),
    );
    addFile(db, "f1");
    syncDispatch(
      db,
      setBackground({ parentId: inboxParent, attachmentId: "wave" }),
    );
    syncDispatch(
      db,
      setBackgroundPanelOpacity({ parentId: inboxParent, panelOpacity: 0.4 }),
    );
    syncDispatch(
      db,
      setBackground({
        parentId: timelineBackgroundParentId,
        attachmentId: "f1",
      }),
    );

    const linkIdOf = (parentId: string) =>
      read(db).links.find((link) => link.parentId === parentId)?.id;
    const inboxLinkId = linkIdOf(inboxParent);
    syncDispatch(db, migratePresetBackgroundFiles({}));
    // Same row, so a removal from a device that has not migrated deletes it.
    expect(linkIdOf(inboxParent)).toBe(inboxLinkId);
    const backgroundOf = (parentId: string) =>
      selectSync(db, { selector: background, args: { parentId } });
    expect(backgroundOf(inboxParent)).toMatchObject({
      kind: "preset",
      preset: { id: "vYc1k5x_f7I" },
      panelOpacity: 0.4,
    });
    expect(attachmentIdOf(backgroundOf(timelineBackgroundParentId))).toBe("f1");

    // Applied once: a preset file picked later by an older client stays.
    syncDispatch(
      db,
      setBackground({ parentId: inboxParent, attachmentId: "wave" }),
    );
    syncDispatch(db, migratePresetBackgroundFiles({}));
    expect(attachmentIdOf(backgroundOf(inboxParent))).toBe("wave");
  });

  test("default backgrounds fill only surfaces without one", () => {
    const backgroundsOf = (db: HyperDB, inboxId: string) =>
      [timelineBackgroundParentId, projectBackgroundParentId(inboxId)].map(
        (parentId) =>
          read(db).links.find((link) => link.parentId === parentId)
            ?.attachmentId,
      );

    const fresh = createDB();
    const freshInbox = syncDispatch(fresh, createInboxIfNotExists({}));
    syncDispatch(fresh, setDefaultBackgrounds({ timelineDaily: false }));
    expect(backgroundsOf(fresh, freshInbox.id)).toEqual([
      "preset:mmcSaJrRuCM",
      "preset:vYc1k5x_f7I",
    ]);

    const daily = createDB();
    const dailyInbox = syncDispatch(daily, createInboxIfNotExists({}));
    addFile(daily, "f1");
    syncDispatch(
      daily,
      setBackground({
        parentId: projectBackgroundParentId(dailyInbox.id),
        attachmentId: "f1",
      }),
    );
    syncDispatch(daily, setDefaultBackgrounds({ timelineDaily: true }));
    expect(backgroundsOf(daily, dailyInbox.id)).toEqual([
      dailyBackgroundAttachmentId,
      "f1",
    ]);
  });

  test("a background keeps its panel opacity when its image is replaced", () => {
    const db = createDB();
    const panelOpacityOf = () =>
      selectSync(db, {
        selector: background,
        args: { parentId: timelineBackgroundParentId },
      })?.panelOpacity;
    const setOpacity = (panelOpacity: number) =>
      syncDispatch(
        db,
        setBackgroundPanelOpacity({
          parentId: timelineBackgroundParentId,
          panelOpacity,
        }),
      );
    addFile(db, "f1");
    addFile(db, "f2");

    setOpacity(0.3);
    expect(panelOpacityOf()).toBeUndefined();

    syncDispatch(
      db,
      setBackground({
        parentId: timelineBackgroundParentId,
        attachmentId: "f1",
      }),
    );
    expect(panelOpacityOf()).toBeUndefined();
    setOpacity(0.3);
    expect(panelOpacityOf()).toBe(0.3);

    syncDispatch(
      db,
      setBackground({
        parentId: timelineBackgroundParentId,
        attachmentId: "f2",
      }),
    );
    expect(panelOpacityOf()).toBe(0.3);

    expect(() => setOpacity(1.5)).toThrow("Panel opacity must be within 0..1");
  });

  test("backgrounds are listed under their surface and go with it", () => {
    const db = createDB();
    const project = syncDispatch(
      db,
      createProject({ project: { title: "P" }, position: "append" }),
    );
    const mindmap = syncDispatch(db, createMindmap({ title: "M" }));
    addFile(db, "f1");
    const parentIds = [
      projectBackgroundParentId(project.id),
      mindmapBackgroundParentId(mindmap.id),
      timelineBackgroundParentId,
    ];
    // An unnamed map goes by its center topic, as everywhere else.
    const unnamed = syncDispatch(db, createMindmap({}));
    syncDispatch(
      db,
      updateMindmapNode({ id: unnamed.id, node: { title: "Roadmap" } }),
    );
    parentIds.push(mindmapBackgroundParentId(unnamed.id));
    for (const parentId of parentIds) {
      syncDispatch(db, setBackground({ parentId, attachmentId: "f1" }));
    }

    expect(
      selectSync(db, {
        selector: attachmentUsages,
        args: { attachmentIds: ["f1"] },
      }).f1,
    ).toEqual(
      expect.arrayContaining(
        [
          [parentIds[0], "P"],
          [parentIds[1], "M"],
          [parentIds[2], "Timeline"],
          [parentIds[3], "Roadmap"],
        ].map(([parentId, title]) => ({
          parentType: attachmentBackgroundType,
          parentId,
          title,
          trashed: false,
        })),
      ),
    );

    syncDispatch(db, deleteProjects({ ids: [project.id] }));
    syncDispatch(db, deleteMindmap({ id: mindmap.id }));
    syncDispatch(db, deleteMindmap({ id: unnamed.id }));
    expect(read(db).links.map((link) => link.parentId)).toEqual([
      timelineBackgroundParentId,
    ]);
  });

  test("backups restore backgrounds, the inbox's included", () => {
    const db = createDB();
    const inbox = syncDispatch(db, createInboxIfNotExists({}));
    const mindmap = syncDispatch(db, createMindmap({}));
    addFile(db, "f1");
    for (const parentId of [
      projectBackgroundParentId(inbox.id),
      mindmapBackgroundParentId(mindmap.id),
      timelineBackgroundParentId,
    ]) {
      syncDispatch(db, setBackground({ parentId, attachmentId: "f1" }));
      syncDispatch(
        db,
        setBackgroundPanelOpacity({ parentId, panelOpacity: 0.4 }),
      );
    }
    const backup = selectSync(db, { selector: getSpaceBackup, args: {} });

    // Another space derives another inbox ID.
    const restored = new DB(new BptreeInmemDriver(), {
      traits: [dbIdTrait("space", "b0000000-0000-4000-8000-000000000002")],
    });
    execSync(restored.loadTables(registeredSpaceSyncableTables));
    syncDispatch(restored, loadSpaceBackup({ backup }));
    const restoredInbox = syncDispatch(restored, createInboxIfNotExists({}));

    expect(restoredInbox.id).not.toBe(inbox.id);
    for (const parentId of [
      projectBackgroundParentId(restoredInbox.id),
      mindmapBackgroundParentId(mindmap.id),
      timelineBackgroundParentId,
    ]) {
      const restoredBackground = selectSync(restored, {
        selector: background,
        args: { parentId },
      });
      expect(attachmentIdOf(restoredBackground)).toBe("f1");
      expect(restoredBackground?.panelOpacity).toBe(0.4);
    }
  });

  // Text edits are not undo steps, so undoing file changes would leave
  // references behind with no file or no link.
  test("adding, listing, and deleting files are not undo steps", () => {
    const db = new SubscribableDB(createDB());
    const history = undoMiddleware(db, {
      tables: registeredSpaceSyncableTables,
    });

    addFile(db, "f1", "t1");
    addFile(db, "f2");
    syncDispatch(
      db,
      attachToItem({
        attachmentId: "f2",
        parentType: taskType,
        parentId: "t1",
      }),
    );
    syncDispatch(
      db,
      updateTask({ id: "t2", task: { content: "![f1](wbd-attachment:f1)" } }),
    );
    const [first] = selectSync(db, {
      selector: itemAttachments,
      args: { parentType: taskType, parentId: "t1" },
    });
    syncDispatch(db, removeItemAttachment({ id: first!.link.id }));
    syncDispatch(db, deleteAttachments({ ids: ["f2"] }));

    expect(history.canUndo).toBe(false);
    expect(listOf(db, "t2")).toEqual(["f1"]);
  });

  test("undoing a conversion brings the item's files back", () => {
    const db = new SubscribableDB(createDB());
    addFile(db, "f1", "t1");
    const history = undoMiddleware(db, {
      tables: registeredSpaceSyncableTables,
    });

    syncDispatch(db, convertTaskToNote({ taskId: "t1" }));
    execSync(history.undo());

    expect(listOf(db, "t1")).toEqual(["f1"]);
  });
});
