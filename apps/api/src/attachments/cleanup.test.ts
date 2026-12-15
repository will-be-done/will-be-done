import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, test } from "bun:test";
import {
  createAction,
  DB,
  deleteRows,
  execSync,
  insert,
  selectFrom,
  SubscribableDB,
  syncDispatch,
  v,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { changeId, changesTable } from "@will-be-done/slices/common";
import {
  type Attachment,
  attachmentBackgroundType,
  attachmentsTable,
  type ItemAttachment,
  attachmentType,
  type Comment,
  commentsTable,
  commentType,
  itemAttachmentsTable,
  itemAttachmentType,
  mindmapNodesTable,
  mindmapNodeType,
  mindmapsTable,
  mindmapType,
  projectsTable,
  registeredSpaceSyncableTables,
  tasksTable,
  taskType,
  trashedTasksTable,
  trashedTaskType,
} from "@will-be-done/slices/space";
import { Effect } from "effect";
import {
  DELETED_ATTACHMENT_GRACE_MS,
  deleteUnlinkedAttachments,
  sweepSpaceAttachments,
  UNLINKED_ATTACHMENT_GRACE_MS,
  UNSYNCED_ATTACHMENT_GRACE_MS,
} from "./cleanup";
import {
  AttachmentStorage,
  type AttachmentStore,
  makeLocalAttachmentStorage,
} from "./storage";
import {
  attachmentSweepMarksTable,
  installAttachmentSweepHooks,
} from "./tables";

const now = Date.UTC(2026, 10, 7);
const spaceId = "space";
const hlc = (ms: number) => `${String(ms).padStart(16, "0")}-00000000-client`;
const action = createAction();

const file = (id: string): Attachment => ({
  type: attachmentType,
  id,
  name: `${id}.png`,
  mimeType: "image/png",
  size: 1,
  sha256: "a".repeat(64),
  createdAt: 0,
});

const link = (attachmentId: string): ItemAttachment => ({
  type: itemAttachmentType,
  id: `link-${attachmentId}`,
  attachmentId,
  parentType: "task",
  parentId: "task",
  orderToken: "a",
  createdAt: 0,
});

const seed = action({
  name: "seedAttachmentCleanupTest",
  args: {},
  handler: function* () {
    yield* insert(attachmentsTable, [file("live"), file("unlisted")]);
    yield* insert(itemAttachmentsTable, [link("live")]);
    // Deleted by a replica whose clock is a year behind.
    yield* insert(changesTable, [
      {
        id: changeId(attachmentsTable.tableName, "deleted"),
        entityId: "deleted",
        tableName: attachmentsTable.tableName,
        createdAt: hlc(0),
        updatedAt: hlc(now - 365 * DELETED_ATTACHMENT_GRACE_MS),
        deletedAt: hlc(now - 365 * DELETED_ATTACHMENT_GRACE_MS),
        clientId: "client",
        changes: {},
      },
    ]);
  },
});

const setLink = action({
  name: "setLinkAttachmentCleanupTest",
  args: { attachmentId: v.string(), linked: v.boolean() },
  handler: function* ({ attachmentId, linked }) {
    if (linked) yield* insert(itemAttachmentsTable, [link(attachmentId)]);
    else yield* deleteRows(itemAttachmentsTable, [`link-${attachmentId}`]);
  },
});

const rowIds = createAction()({
  name: "rowIdsAttachmentCleanupTest",
  args: {},
  handler: function* () {
    return (yield* selectFrom(attachmentsTable, "byIds")).map(({ id }) => id);
  },
});

let root: string | undefined;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

const addBackgroundLink = action({
  name: "addBackgroundLinkAttachmentCleanupTest",
  args: { attachmentId: v.string() },
  handler: function* ({ attachmentId }) {
    yield* insert(itemAttachmentsTable, [
      {
        ...link(attachmentId),
        parentType: attachmentBackgroundType,
        parentId: "project:p1",
      },
    ]);
  },
});

// Set on another device while this one deleted the project or mindmap.
const addDeletedOwnerBackgrounds = action({
  name: "addDeletedOwnerBackgroundsAttachmentCleanupTest",
  args: {},
  handler: function* () {
    const owners = [
      [projectsTable, "project"],
      [mindmapsTable, "mindmap"],
    ] as const;
    yield* insert(
      itemAttachmentsTable,
      owners.map(([, kind]) => ({
        ...link("unlisted"),
        id: `link-gone-${kind}`,
        parentType: attachmentBackgroundType,
        parentId: `${kind}:gone`,
      })),
    );
    yield* insert(
      changesTable,
      owners.map(([table]) => ({
        id: changeId(table.tableName, "gone"),
        entityId: "gone",
        tableName: table.tableName,
        createdAt: hlc(now - 1000),
        updatedAt: hlc(now - 500),
        deletedAt: hlc(now - 500),
        clientId: "client",
        changes: {},
      })),
    );
  },
});

// "unlisted" on a deleted topic, a deleted comment, and the center of a
// deleted map that never had its row; "live" on a topic and a comment not
// synced yet and on the center of a live map whose row was tombstoned.
const addTopicLinks = action({
  name: "addTopicLinksAttachmentCleanupTest",
  args: {},
  handler: function* () {
    yield* insert(itemAttachmentsTable, [
      {
        ...link("unlisted"),
        id: "link-gone-topic",
        parentType: mindmapNodeType,
        parentId: "gone",
      },
      {
        ...link("unlisted"),
        id: "link-gone-map",
        parentType: mindmapNodeType,
        parentId: "old-map",
      },
      {
        ...link("unlisted"),
        id: "link-gone-comment",
        parentType: commentType,
        parentId: "gone-comment",
      },
      ...(
        [
          ["unlisted", "orphan-comment"],
          ["unlisted", "orphan-reply"],
          ["unlisted", "old-center-comment"],
          ["live", "trashed-comment"],
          ["live", "center-comment"],
        ] as const
      ).map(
        ([file, comment]): ItemAttachment => ({
          ...link(file),
          id: `link-${comment}`,
          parentType: commentType,
          parentId: comment,
        }),
      ),
      {
        ...link("live"),
        id: "link-pending-comment",
        parentType: commentType,
        parentId: "pending-comment",
      },
      {
        ...link("live"),
        id: "link-pending-topic",
        parentType: mindmapNodeType,
        parentId: "pending",
      },
      {
        ...link("live"),
        id: "link-live-map",
        parentType: mindmapNodeType,
        parentId: "live-map",
      },
    ]);
    yield* insert(mindmapsTable, [
      {
        type: mindmapType,
        id: "live-map",
        title: "Map",
        orderToken: "a0",
        createdAt: now,
      },
    ]);
    // An item deleted elsewhere, a trashed one, a reply to a deleted
    // comment, and the center of a live map whose row was tombstoned.
    const onItem = (
      id: string,
      parentType: Comment["parentType"],
      parentId: string,
      replyToId?: string,
    ): Comment => ({
      type: commentType,
      id,
      parentType,
      parentId,
      content: id,
      createdAt: now,
      ...(replyToId ? { replyToId } : {}),
    });
    yield* insert(commentsTable, [
      onItem("orphan-comment", taskType, "gone-task"),
      onItem("orphan-reply", taskType, "pending-task", "gone-comment"),
      onItem("trashed-comment", taskType, "trashed-task"),
      onItem("center-comment", mindmapNodeType, "live-map"),
      onItem("old-center-comment", mindmapNodeType, "old-map"),
    ]);
    yield* insert(trashedTasksTable, [
      {
        type: trashedTaskType,
        id: "trashed-task",
        trashedAt: now,
        snapshot: "{}",
      },
    ]);
    yield* insert(changesTable, [
      ...["gone-task", "trashed-task"].map((entityId) => ({
        id: changeId(tasksTable.tableName, entityId),
        entityId,
        tableName: tasksTable.tableName,
        createdAt: hlc(now - 1000),
        updatedAt: hlc(now - 500),
        deletedAt: hlc(now - 500),
        clientId: "client",
        changes: {},
      })),
      {
        id: changeId(commentsTable.tableName, "gone-comment"),
        entityId: "gone-comment",
        tableName: commentsTable.tableName,
        createdAt: hlc(now - 1000),
        updatedAt: hlc(now - 500),
        deletedAt: hlc(now - 500),
        clientId: "client",
        changes: {},
      },
      {
        id: changeId(mindmapNodesTable.tableName, "gone"),
        entityId: "gone",
        tableName: mindmapNodesTable.tableName,
        createdAt: hlc(now - 1000),
        updatedAt: hlc(now - 500),
        deletedAt: hlc(now - 500),
        clientId: "client",
        changes: {},
      },
      {
        id: changeId(mindmapsTable.tableName, "old-map"),
        entityId: "old-map",
        tableName: mindmapsTable.tableName,
        createdAt: hlc(now - 1000),
        updatedAt: hlc(now - 500),
        deletedAt: hlc(now - 500),
        clientId: "client",
        changes: {},
      },
      {
        id: changeId(mindmapNodesTable.tableName, "live-map"),
        entityId: "live-map",
        tableName: mindmapNodesTable.tableName,
        createdAt: hlc(now - 1000),
        updatedAt: hlc(now - 500),
        deletedAt: hlc(now - 500),
        clientId: "client",
        changes: {},
      },
    ]);
  },
});

const linkIds = createAction()({
  name: "linkIdsAttachmentCleanupTest",
  args: {},
  handler: function* () {
    return (yield* selectFrom(itemAttachmentsTable, "byIds")).map(
      ({ id }) => id,
    );
  },
});

const addRow = action({
  name: "addRowAttachmentCleanupTest",
  args: { id: v.string() },
  handler: function* ({ id }) {
    yield* insert(attachmentsTable, [file(id)]);
  },
});

const setup = async (
  ids: string[],
  wrap: (storage: AttachmentStore, db: SubscribableDB) => AttachmentStore = (
    s,
  ) => s,
) => {
  root = await mkdtemp(path.join(tmpdir(), "wbd-attachments-"));
  const local = makeLocalAttachmentStorage(root);
  const db = new SubscribableDB(new DB(new BptreeInmemDriver()));
  installAttachmentSweepHooks(db);
  execSync(
    db.loadTables([
      ...registeredSpaceSyncableTables,
      changesTable,
      attachmentSweepMarksTable,
    ]),
  );
  syncDispatch(db, seed({}));
  const storage = wrap(local, db);
  for (const id of ids) {
    await Effect.runPromise(
      storage.put(spaceId, id, Readable.from([Buffer.from(id)]), {
        size: id.length,
      }),
    );
  }
  const sweep = (at: number) =>
    Effect.runPromise(
      sweepSpaceAttachments(spaceId, db, at).pipe(
        Effect.provideService(AttachmentStorage, storage),
      ),
    );
  const stored = async () =>
    (await Effect.runPromise(storage.list(spaceId))).map(({ id }) => id).sort();
  return { db, sweep, stored };
};

describe("attachment storage cleanup", () => {
  test("removes bytes a grace period after this server saw them unused", async () => {
    const { sweep, stored } = await setup(["live", "deleted", "unsynced"]);

    await sweep(now);
    expect(await stored()).toEqual(["deleted", "live", "unsynced"]);

    await sweep(now + DELETED_ATTACHMENT_GRACE_MS);
    expect(await stored()).toEqual(["live", "unsynced"]);

    await sweep(now + UNSYNCED_ATTACHMENT_GRACE_MS);
    expect(await stored()).toEqual(["live"]);
  });

  test("deletes files no item listed for the grace period", async () => {
    const { db, sweep } = await setup([]);
    syncDispatch(db, setLink({ attachmentId: "live", linked: false }));

    await sweep(now);
    // Listed again by a replica that was offline, and unlisted again before
    // any sweep saw it.
    syncDispatch(db, setLink({ attachmentId: "live", linked: true }));
    syncDispatch(db, setLink({ attachmentId: "live", linked: false }));
    await sweep(now + UNLINKED_ATTACHMENT_GRACE_MS);

    expect(syncDispatch(db, rowIds({})).sort()).toEqual(["live"]);

    await sweep(now + UNLINKED_ATTACHMENT_GRACE_MS * 2);
    expect(syncDispatch(db, rowIds({}))).toEqual([]);
  });

  test("keeps bytes whose row arrived while the sweep ran", async () => {
    let revived: string | undefined;
    const { sweep, stored } = await setup(["a", "b"], (storage, db) => ({
      ...storage,
      delete: (space, id) => {
        // A client syncs the other file's row while this one is deleted.
        if (!revived) {
          revived = id === "a" ? "b" : "a";
          syncDispatch(db, addRow({ id: revived }));
        }
        return storage.delete(space, id);
      },
    }));

    await sweep(now);
    await sweep(now + UNSYNCED_ATTACHMENT_GRACE_MS);

    expect(await stored()).toEqual([revived!]);
  });

  test("unlists files from deleted topics and comments, not from ones yet to arrive", async () => {
    const { db, sweep } = await setup([]);
    syncDispatch(db, setLink({ attachmentId: "live", linked: false }));
    syncDispatch(db, addTopicLinks({}));

    await sweep(now);
    expect(syncDispatch(db, linkIds({})).sort()).toEqual([
      "link-center-comment",
      "link-live-map",
      "link-pending-comment",
      "link-pending-topic",
      "link-trashed-comment",
    ]);

    await sweep(now + UNLINKED_ATTACHMENT_GRACE_MS);
    expect(syncDispatch(db, rowIds({}))).toEqual(["live"]);
  });

  test("keeps files used as backgrounds", async () => {
    const { db, sweep } = await setup([]);
    syncDispatch(db, setLink({ attachmentId: "live", linked: false }));
    syncDispatch(db, addBackgroundLink({ attachmentId: "live" }));

    await sweep(now);
    await sweep(now + UNLINKED_ATTACHMENT_GRACE_MS);

    expect(syncDispatch(db, rowIds({}))).toEqual(["live"]);
  });

  test("unlists backgrounds of deleted projects and mindmaps", async () => {
    const { db, sweep } = await setup([]);
    syncDispatch(db, setLink({ attachmentId: "live", linked: false }));
    syncDispatch(db, addBackgroundLink({ attachmentId: "live" }));
    syncDispatch(db, addDeletedOwnerBackgrounds({}));

    await sweep(now);
    expect(syncDispatch(db, linkIds({}))).toEqual(["link-live"]);

    await sweep(now + UNLINKED_ATTACHMENT_GRACE_MS);
    expect(syncDispatch(db, rowIds({}))).toEqual(["live"]);
  });

  test("an expired file listed again is not deleted", async () => {
    const { db } = await setup([]);
    syncDispatch(db, setLink({ attachmentId: "live", linked: false }));
    syncDispatch(db, setLink({ attachmentId: "live", linked: true }));

    const deleted = syncDispatch(
      db,
      deleteUnlinkedAttachments({ ids: ["live", "unlisted"] }),
    );

    expect(deleted).toEqual(["unlisted"]);
    expect(syncDispatch(db, rowIds({}))).toEqual(["live"]);
  });
});
