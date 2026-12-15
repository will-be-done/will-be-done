import {
  asyncDispatch,
  deleteRows,
  selectAsync,
  selectFrom,
  upsert,
  v,
  type HyperDB,
} from "@will-be-done/hyperdb";
import {
  changeId,
  changesTable,
  isDeletedChange,
} from "@will-be-done/slices/common";
import {
  allAttachments,
  attachmentBackgroundType,
  attachmentRowStates,
  type Comment,
  commentsTable,
  commentType,
  deleteAttachments,
  itemAttachmentsTable,
  mindmapNodesTable,
  mindmapNodeType,
  mindmapBackgroundParentId,
  mindmapsTable,
  notesTable,
  noteType,
  projectBackgroundParentId,
  projectsTable,
  tasksTable,
  taskTemplatesTable,
  taskTemplateType,
  taskType,
  trashedTasksTable,
  unlinkedAttachmentIds,
} from "@will-be-done/slices/space";
import { Clock, Effect, Schedule } from "effect";
import { action, selector } from "../builders";
import { getLoadedHyperDBs } from "../db/db";
import { AttachmentStorage } from "./storage";
import { type AttachmentSweepMark, attachmentSweepMarksTable } from "./tables";

const DAY_MS = 24 * 60 * 60 * 1000;
// Every grace period counts from when this server first saw the file unused,
// so a replica's clock or a delete synced late never shortens it.
//
// A file no item lists stays long enough for offline replicas that listed it
// meanwhile to sync. Deciding here, on the merged state, means a replica never
// deletes a file another one has just listed.
export const UNLINKED_ATTACHMENT_GRACE_MS = 30 * DAY_MS;
// Bytes of a deleted file stay long enough for offline replicas that still
// hold the row to settle.
export const DELETED_ATTACHMENT_GRACE_MS = 7 * DAY_MS;
// Bytes without a row are usually a failed upload, but a server restored from
// a backup also has no rows for files added since. Those rows return as
// clients reconnect, and the bytes are never uploaded again, so they must
// outlast the restore.
export const UNSYNCED_ATTACHMENT_GRACE_MS = 30 * DAY_MS;
const BATCH_SIZE = 200;

const sweepMarks = selector({
  name: "attachmentSweepMarks",
  args: {},
  handler: function* attachmentSweepMarks() {
    return yield* selectFrom(attachmentSweepMarksTable, "byIds");
  },
});

// Checks and deletes in one transaction, so a file listed again since the
// sweep read it is kept.
export const deleteUnlinkedAttachments = action({
  name: "deleteUnlinkedAttachments",
  args: { ids: v.array(v.string()) },
  handler: function* deleteUnlinkedAttachments({ ids }) {
    const unlinked = yield* unlinkedAttachmentIds({ ids });
    if (unlinked.length > 0) yield* deleteAttachments({ ids: unlinked });
    return unlinked;
  },
});

// Removing a topic deletes its links, but one added meanwhile on another
// device survives the merge. Topics are never trashed, so nothing else would
// remove it, and it would keep its file forever. Only deleted topics count: a
// topic that has not arrived yet, or a central topic standing in for its
// row, must keep its links.
export const deleteRemovedTopicLinks = action({
  name: "deleteRemovedTopicLinks",
  args: {},
  handler: function* deleteRemovedTopicLinks() {
    const links = yield* selectFrom(
      itemAttachmentsTable,
      "byParentOrder",
    ).where((q) => q.eq("parentType", mindmapNodeType));
    const nodeIds = [...new Set(links.map((link) => link.parentId))];
    if (nodeIds.length === 0) return [];
    const live = new Set(
      (yield* selectFrom(mindmapNodesTable, "byId").where((q) =>
        nodeIds.map((id) => q.eq("id", id)),
      )).map((node) => node.id),
    );
    // A central topic shares its map's ID and lives with its map, even when
    // it has no row or its row was tombstoned before a backup import.
    const unrowed = nodeIds.filter((id) => !live.has(id));
    if (unrowed.length === 0) return [];
    const liveMaps = new Set(
      (yield* selectFrom(mindmapsTable, "byId").where((q) =>
        unrowed.map((id) => q.eq("id", id)),
      )).map((map) => map.id),
    );
    const missing = unrowed.filter((id) => !liveMaps.has(id));
    if (missing.length === 0) return [];
    const removed = new Set(
      (yield* selectFrom(changesTable, "byId").where((q) =>
        missing.flatMap((id) => [
          q.eq("id", changeId(mindmapNodesTable.tableName, id)),
          q.eq("id", changeId(mindmapsTable.tableName, id)),
        ]),
      ))
        .filter(isDeletedChange)
        .map((change) => change.entityId),
    );
    const orphans = links
      .filter((link) => removed.has(link.parentId))
      .map((link) => link.id);
    if (orphans.length > 0) yield* deleteRows(itemAttachmentsTable, orphans);
    return orphans;
  },
});

// Deleting a comment or its item deletes the comment's links, but a comment
// edited or added meanwhile on another device survives the merge, as with
// topics above. Its comment, its item, or the comment it replies to is then
// tombstoned. Trashing also tombstones the item, but trashed items keep their
// comments and files.
const commentItemTables = {
  [taskType]: tasksTable,
  [taskTemplateType]: taskTemplatesTable,
  [noteType]: notesTable,
  [mindmapNodeType]: mindmapNodesTable,
};

export const deleteRemovedCommentLinks = action({
  name: "deleteRemovedCommentLinks",
  args: {},
  handler: function* deleteRemovedCommentLinks() {
    const links = yield* selectFrom(
      itemAttachmentsTable,
      "byParentOrder",
    ).where((q) => q.eq("parentType", commentType));
    const commentIds = [...new Set(links.map((link) => link.parentId))];
    if (commentIds.length === 0) return [];
    const comments = yield* selectFrom(commentsTable, "byId").where((q) =>
      commentIds.map((id) => q.eq("id", id)),
    );
    const commentChange = (id: string) => changeId(commentsTable.tableName, id);
    // A central topic may have no row; deleting its map tombstones only the map.
    const itemChanges = (comment: Comment) => [
      changeId(
        commentItemTables[comment.parentType].tableName,
        comment.parentId,
      ),
      ...(comment.parentType === mindmapNodeType
        ? [changeId(mindmapsTable.tableName, comment.parentId)]
        : []),
    ];
    const changeIds = [
      ...commentIds.map(commentChange),
      ...comments.flatMap(itemChanges),
      ...comments.flatMap((comment) =>
        comment.replyToId === undefined
          ? []
          : [commentChange(comment.replyToId)],
      ),
    ];
    const deleted = new Set(
      (yield* selectFrom(changesTable, "byId").where((q) =>
        [...new Set(changeIds)].map((id) => q.eq("id", id)),
      ))
        .filter(isDeletedChange)
        .map((change) => change.id),
    );
    const itemDeleted = (comment: Comment) =>
      itemChanges(comment).some((id) => deleted.has(id));
    const deletedItemIds = [
      ...new Set(
        comments.filter(itemDeleted).map((comment) => comment.parentId),
      ),
    ];
    // A central topic shares its map's ID and lives with its map.
    const keptItems = new Set(
      deletedItemIds.length === 0
        ? []
        : [
            ...(yield* selectFrom(trashedTasksTable, "byId").where((q) =>
              deletedItemIds.map((id) => q.eq("id", id)),
            )),
            ...(yield* selectFrom(mindmapsTable, "byId").where((q) =>
              deletedItemIds.map((id) => q.eq("id", id)),
            )),
          ].map(({ id }) => id),
    );
    const removed = new Set(
      commentIds.filter((id) => deleted.has(commentChange(id))),
    );
    for (const comment of comments) {
      if (
        (itemDeleted(comment) && !keptItems.has(comment.parentId)) ||
        (comment.replyToId !== undefined &&
          deleted.has(commentChange(comment.replyToId)))
      ) {
        removed.add(comment.id);
      }
    }
    const orphans = links
      .filter((link) => removed.has(link.parentId))
      .map((link) => link.id);
    if (orphans.length > 0) yield* deleteRows(itemAttachmentsTable, orphans);
    return orphans;
  },
});

// Deleting a project or mindmap deletes its background links, but one set
// meanwhile on another device survives the merge, as with topics above.
export const deleteRemovedBackgroundLinks = action({
  name: "deleteRemovedBackgroundLinks",
  args: {},
  handler: function* deleteRemovedBackgroundLinks() {
    const links = yield* selectFrom(
      itemAttachmentsTable,
      "byParentOrder",
    ).where((q) => q.eq("parentType", attachmentBackgroundType));
    const ownerChangeIdOf = new Map(
      links.flatMap((link) => {
        for (const [table, parentIdOf] of [
          [projectsTable, projectBackgroundParentId],
          [mindmapsTable, mindmapBackgroundParentId],
        ] as const) {
          const id = link.parentId.slice(link.parentId.indexOf(":") + 1);
          if (link.parentId === parentIdOf(id)) {
            return [[link.id, changeId(table.tableName, id)] as const];
          }
        }
        return [];
      }),
    );
    const changeIds = [...new Set(ownerChangeIdOf.values())];
    if (changeIds.length === 0) return [];
    const removed = new Set(
      (yield* selectFrom(changesTable, "byId").where((q) =>
        changeIds.map((id) => q.eq("id", id)),
      ))
        .filter(isDeletedChange)
        .map((change) => change.id),
    );
    const orphans = links
      .filter((link) => removed.has(ownerChangeIdOf.get(link.id) ?? ""))
      .map((link) => link.id);
    if (orphans.length > 0) yield* deleteRows(itemAttachmentsTable, orphans);
    return orphans;
  },
});

const saveSweepMarks = action({
  name: "saveAttachmentSweepMarks",
  args: {
    marks: v.array(attachmentSweepMarksTable.v()),
    cleared: v.array(v.string()),
  },
  handler: function* saveAttachmentSweepMarks({ marks, cleared }) {
    if (marks.length > 0) yield* upsert(attachmentSweepMarksTable, marks);
    if (cleared.length > 0)
      yield* deleteRows(attachmentSweepMarksTable, cleared);
  },
});

// A full pass over the space's files, as maintenance; not for request paths.
export const sweepSpaceAttachments = (
  spaceId: string,
  db: HyperDB,
  now: number,
) =>
  Effect.gen(function* () {
    const storage = yield* AttachmentStorage;
    const unseen = new Map(
      (yield* Effect.promise(() =>
        selectAsync(db, { selector: sweepMarks, args: {} }),
      )).map((mark) => [mark.id, mark]),
    );
    const marks: AttachmentSweepMark[] = [];
    // When the file was first seen unused for this reason.
    const unusedSince = (id: string, reason: AttachmentSweepMark["reason"]) => {
      const mark = unseen.get(id);
      unseen.delete(id);
      if (mark?.reason === reason) return mark.since;
      marks.push({ id, reason, since: now });
      return now;
    };

    yield* Effect.promise(() => asyncDispatch(db, deleteRemovedTopicLinks({})));
    yield* Effect.promise(() =>
      asyncDispatch(db, deleteRemovedCommentLinks({})),
    );
    yield* Effect.promise(() =>
      asyncDispatch(db, deleteRemovedBackgroundLinks({})),
    );
    const rows = yield* Effect.promise(() =>
      selectAsync(db, { selector: allAttachments, args: {} }),
    );
    const expired: string[] = [];
    for (let i = 0; i < rows.length; i += BATCH_SIZE) {
      const unlinked = yield* Effect.promise(() =>
        selectAsync(db, {
          selector: unlinkedAttachmentIds,
          args: { ids: rows.slice(i, i + BATCH_SIZE).map(({ id }) => id) },
        }),
      );
      for (const id of unlinked) {
        if (unusedSince(id, "unlinked") <= now - UNLINKED_ATTACHMENT_GRACE_MS) {
          expired.push(id);
        }
      }
    }
    const deletedRows =
      expired.length > 0
        ? yield* Effect.promise(() =>
            asyncDispatch(db, deleteUnlinkedAttachments({ ids: expired })),
          )
        : [];

    const files = yield* storage.list(spaceId);
    const removed: string[] = [];
    for (let i = 0; i < files.length; i += BATCH_SIZE) {
      const batch = files.slice(i, i + BATCH_SIZE);
      const states = yield* Effect.promise(() =>
        selectAsync(db, {
          selector: attachmentRowStates,
          args: { ids: batch.map((file) => file.id) },
        }),
      );
      for (const { id } of batch) {
        const state = states[id]?.state;
        const expired =
          state === "deleted"
            ? unusedSince(id, "deleted") <= now - DELETED_ATTACHMENT_GRACE_MS
            : state === "unknown" &&
              unusedSince(id, "unknown") <= now - UNSYNCED_ATTACHMENT_GRACE_MS;
        if (!expired) continue;
        // Sync may have brought the row back since the batch was read.
        const current = yield* Effect.promise(() =>
          selectAsync(db, {
            selector: attachmentRowStates,
            args: { ids: [id] },
          }),
        );
        if (current[id]?.state !== state) continue;
        yield* storage.delete(spaceId, id);
        removed.push(id);
      }
    }

    // Files listed again, or gone for good, start over if they come back.
    yield* Effect.promise(() =>
      asyncDispatch(
        db,
        saveSweepMarks({
          marks,
          cleared: [...unseen.keys(), ...removed],
        }),
      ),
    );
    return { deletedRows, removed };
  });

// Sweeps spaces this server has loaded. Spaces load when a client syncs, so
// active spaces stay clean without opening, and keeping open, every database.
// One space failing does not stop the others.
export const sweepStoredAttachments = (databases = getLoadedHyperDBs()) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const { database, dbType, db } of databases) {
      if (dbType !== "space") continue;
      const spaceId = database.slice("space-".length);
      yield* sweepSpaceAttachments(spaceId, db, now).pipe(
        Effect.tap(({ deletedRows, removed }) =>
          deletedRows.length + removed.length > 0
            ? Effect.log(
                `[Attachments] Deleted ${deletedRows.length} unlisted files and ${removed.length} stored files from space ${spaceId}`,
              )
            : Effect.void,
        ),
        Effect.catchCause((cause) =>
          Effect.logError(
            `[Attachments] Cleanup failed for space ${spaceId}`,
            cause,
          ),
        ),
      );
    }
  });

// Daily while its scope is open. The first run waits a random part of an
// hour, so restarts of several instances spread out.
export const attachmentCleanup = Effect.suspend(() =>
  sweepStoredAttachments(),
).pipe(
  Effect.catchCause((cause) =>
    Effect.logError("[Attachments] Cleanup failed", cause),
  ),
  Effect.repeat(Schedule.spaced(DAY_MS)),
  Effect.delay(Math.random() * 60 * 60 * 1000),
);
