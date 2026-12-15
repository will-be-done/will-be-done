import {
  deleteRows,
  insert,
  selectFrom,
  upsert,
  v,
} from "@will-be-done/hyperdb";
import { withoutUndo } from "@will-be-done/hyperdb/undo";
import { generateJitteredKeyBetween } from "fractional-indexing-jittered";
import { uuidv7 } from "uuidv7";
import { action, selector } from "../builders";
import { changeId, changesTable, isDeletedChange } from "../common/changes";
import { createdByField, genUUIDV5Many } from "../traits";
import {
  attachmentIdsInMarkdown,
  removeRichTextDocAttachments,
  seedRichTextDoc,
} from "../common/richText";
import { mindmapDisplayTitle, mindmapNodeOrRootById } from "./mindmapTopics";
import { syncCommentRichText, syncItemRichText } from "./richTextItems";
import {
  presetBackgroundAttachmentId,
  presetBackgroundOf,
  presetByFileName,
} from "./presetBackgrounds";
import {
  type Attachment,
  attachmentBackgroundType,
  attachmentParentType,
  type AttachmentParentType,
  isAttachmentParentType,
  attachmentsTable,
  attachmentType,
  commentsTable,
  commentType,
  type ItemAttachment,
  itemAttachmentsTable,
  itemAttachmentType,
  mindmapNodesTable,
  mindmapsTable,
  mindmapNodeType,
  notesTable,
  noteType,
  projectsTable,
  tasksTable,
  taskTemplatesTable,
  taskTemplateType,
  taskType,
  trashedTasksTable,
  type TrashSnapshot,
  spaceMigrationsTable,
} from "./tables";

export const MAX_ATTACHMENT_SIZE = 50 * 1024 * 1024;

const SHA256_HEX = /^[0-9a-f]{64}$/;
// What an inline reference and server storage can name.
export const ATTACHMENT_ID = /^[A-Za-z0-9_-]+$/;
// Types a browser can show without running anything; the rest download, since
// opening them from a blob URL or the API would run them on that origin.
export const INLINE_ATTACHMENT_TYPE =
  /^(image\/(png|jpeg|gif|webp|avif|bmp)|application\/pdf|text\/plain|audio\/[\w.+-]+|video\/[\w.+-]+)$/;

export const isImageAttachmentType = (mimeType: string) =>
  /^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml)$/.test(mimeType);

// Why a client could not have written this row, if it could not.
export const attachmentRowProblem = ({
  id,
  size,
  sha256,
}: Pick<Attachment, "id" | "size" | "sha256">) => {
  if (!ATTACHMENT_ID.test(id))
    return "Attachment ID may only use A-Z, 0-9, _ and -";
  if (!Number.isInteger(size) || size < 0 || size > MAX_ATTACHMENT_SIZE) {
    return "Attachment exceeds the 50 MB limit";
  }
  if (!SHA256_HEX.test(sha256))
    return "Attachment checksum must be a hex SHA-256";
  return undefined;
};

// Safe integers, so the v1 API can serialize them.
const isPixelSize = (value: number) => Number.isSafeInteger(value) && value > 0;

// Why an image's stored pixel size is invalid, if it is.
export const imageSizeProblem = ({
  width,
  height,
}: Pick<Attachment, "width" | "height">) => {
  if ((width === undefined) !== (height === undefined)) {
    return "Attachment width and height go together";
  }
  if (width !== undefined && !isPixelSize(width)) {
    return "Attachment width must be a positive whole number";
  }
  if (height !== undefined && !isPixelSize(height)) {
    return "Attachment height must be a positive whole number";
  }
  return undefined;
};

export const attachmentById = selector({
  name: "attachmentById",
  args: { id: v.string() },
  handler: function* attachmentById({ id }) {
    return (yield* selectFrom(attachmentsTable, "byId")
      .where((q) => q.eq("id", id))
      .first()) as Attachment | undefined;
  },
});

export const attachmentsByIds = selector({
  name: "attachmentsByIds",
  args: { ids: v.array(v.string()) },
  handler: function* attachmentsByIds({ ids }) {
    if (ids.length === 0) return [];
    return yield* selectFrom(attachmentsTable, "byId").where((q) =>
      ids.map((id) => q.eq("id", id)),
    );
  },
});

// Every file in the space, for the background transfer queue and exports.
export const allAttachments = selector({
  name: "allAttachments",
  args: {},
  handler: function* allAttachments() {
    return yield* selectFrom(attachmentsTable, "byIds");
  },
});

// Newest first; the cursor is the last row of the previous page.
export const attachmentsPage = selector({
  name: "attachmentsPage",
  args: {
    limit: v.number(),
    cursor: v.optional(v.object({ createdAt: v.number(), id: v.string() })),
  },
  handler: function* attachmentsPage({ limit, cursor }) {
    const query = selectFrom(attachmentsTable, "byCreatedAtId");
    const rows = yield* (
      cursor
        ? query.where((q) => [
            q.lt("createdAt", cursor.createdAt),
            q.eq("createdAt", cursor.createdAt).lt("id", cursor.id),
          ])
        : query
    )
      .order("desc")
      .limit(limit + 1);
    return {
      attachments: rows.slice(0, limit),
      hasMore: rows.length > limit,
    };
  },
});

export type AttachmentRowState =
  | { state: "live" }
  | { state: "deleted" }
  | { state: "unknown" };

// For the server's cleanup sweep: which of these files no item lists.
export const unlinkedAttachmentIds = selector({
  name: "unlinkedAttachmentIds",
  args: { ids: v.array(v.string()) },
  handler: function* unlinkedAttachmentIds({ ids }) {
    const linked = new Set(
      (yield* linksOfAttachments(ids)).map((link) => link.attachmentId),
    );
    return ids.filter((id) => !linked.has(id));
  },
});

// For storage cleanup: whether stored bytes still have a row. "unknown" means
// the row never arrived.
export const attachmentRowStates = selector({
  name: "attachmentRowStates",
  args: { ids: v.array(v.string()) },
  handler: function* attachmentRowStates({ ids }) {
    const live = new Set(
      (yield* attachmentsByIds({ ids })).map((file) => file.id),
    );
    const missing = ids.filter((id) => !live.has(id));
    const changes =
      missing.length > 0
        ? yield* selectFrom(changesTable, "byId").where((q) =>
            missing.map((id) =>
              q.eq("id", changeId(attachmentsTable.tableName, id)),
            ),
          )
        : [];
    const changesById = new Map(
      changes.map((change) => [change.entityId, change]),
    );
    return Object.fromEntries(
      ids.map((id): [string, AttachmentRowState] => {
        if (live.has(id)) return [id, { state: "live" }];
        const change = changesById.get(id);
        return change && isDeletedChange(change)
          ? [id, { state: "deleted" }]
          : [id, { state: "unknown" }];
      }),
    );
  },
});

export const itemAttachmentById = selector({
  name: "itemAttachmentById",
  args: { id: v.string() },
  handler: function* itemAttachmentById({ id }) {
    return (yield* selectFrom(itemAttachmentsTable, "byId")
      .where((q) => q.eq("id", id))
      .first()) as ItemAttachment | undefined;
  },
});

export const itemAttachmentLinks = selector({
  name: "itemAttachmentLinks",
  args: { parentType: attachmentParentType, parentId: v.string() },
  handler: function* itemAttachmentLinks({ parentType, parentId }) {
    return yield* selectFrom(itemAttachmentsTable, "byParentOrder").where((q) =>
      q.eq("parentType", parentType).eq("parentId", parentId),
    );
  },
});

// An item's files in list order, each with the link that lists it.
export const itemAttachments = selector({
  name: "itemAttachments",
  args: { parentType: attachmentParentType, parentId: v.string() },
  handler: function* itemAttachments({ parentType, parentId }) {
    const links = yield* itemAttachmentLinks({ parentType, parentId });
    const files = new Map(
      (yield* attachmentsByIds({
        ids: [...new Set(links.map((link) => link.attachmentId))],
      })).map((file) => [file.id, file]),
    );
    return links.flatMap((link) => {
      const attachment = files.get(link.attachmentId);
      return attachment ? [{ link, attachment }] : [];
    });
  },
});

export const itemAttachmentCount = selector({
  name: "itemAttachmentCount",
  args: { parentType: attachmentParentType, parentId: v.string() },
  handler: function* itemAttachmentCount({ parentType, parentId }) {
    return (yield* itemAttachmentLinks({ parentType, parentId })).length;
  },
});

function* linksOfAttachments(attachmentIds: readonly string[]) {
  if (attachmentIds.length === 0) return [];
  return yield* selectFrom(itemAttachmentsTable, "byAttachmentId").where((q) =>
    attachmentIds.map((id) => q.eq("attachmentId", id)),
  );
}

// The files of the item that lists this one, in list order. A file listed
// by several items takes the first of them.
export const attachmentSiblings = selector({
  name: "attachmentSiblings",
  args: { attachmentId: v.string() },
  handler: function* attachmentSiblings({ attachmentId }) {
    const links = yield* linksOfAttachments([attachmentId]);
    const link = links.find((candidate) =>
      isAttachmentParentType(candidate.parentType),
    );
    if (!link || !isAttachmentParentType(link.parentType)) return [];
    return (yield* itemAttachments({
      parentType: link.parentType,
      parentId: link.parentId,
    })).map(({ attachment }) => attachment);
  },
});

export type AttachmentUsage = {
  parentType: Exclude<ItemAttachment["parentType"], typeof commentType>;
  parentId: string;
  title: string;
  trashed: boolean;
  // Set for mindmap topics, which open on their map.
  mindmapId?: string;
};

// Where each attachment on a page is listed. A link whose item is gone
// belongs to an item in the trash: links stay until the trash is emptied.
// Topics are never trashed: a link to a missing one was added while another
// device removed it, and lists nothing until the server sweep deletes it.
export const attachmentUsages = selector({
  name: "attachmentUsages",
  args: { attachmentIds: v.array(v.string()) },
  handler: function* attachmentUsages({ attachmentIds }) {
    // A comment's file is shown as used by the comment's item.
    const allLinks = yield* linksOfAttachments(attachmentIds);
    const commentIds = [
      ...new Set(
        allLinks
          .filter((link) => link.parentType === commentType)
          .map((link) => link.parentId),
      ),
    ];
    const commentItems = new Map(
      (commentIds.length > 0
        ? yield* selectFrom(commentsTable, "byId").where((q) =>
            commentIds.map((id) => q.eq("id", id)),
          )
        : []
      ).map((comment) => [comment.id, comment]),
    );
    const seen = new Set<string>();
    const links = allLinks.flatMap((link) => {
      const item =
        link.parentType === commentType
          ? commentItems.get(link.parentId)
          : { parentType: link.parentType, parentId: link.parentId };
      if (!item) return [];
      const key = `${link.attachmentId}:${item.parentType}:${item.parentId}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [
        { ...link, parentType: item.parentType, parentId: item.parentId },
      ];
    });
    const idsOf = (type: AttachmentParentType) => [
      ...new Set(
        links
          .filter((link) => link.parentType === type)
          .map((link) => link.parentId),
      ),
    ];
    const titles = new Map<string, string>();
    for (const [type, table] of [
      ["task", tasksTable],
      [taskTemplateType, taskTemplatesTable],
      [noteType, notesTable],
    ] as const) {
      const ids = idsOf(type);
      if (ids.length === 0) continue;
      const rows = yield* selectFrom(table, "byId").where((q) =>
        ids.map((id) => q.eq("id", id)),
      );
      for (const row of rows) titles.set(`${type}:${row.id}`, row.title);
    }
    const nodeIds = idsOf(mindmapNodeType);
    const nodeMaps = new Map<string, string>();
    if (nodeIds.length > 0) {
      const nodes = yield* selectFrom(mindmapNodesTable, "byId").where((q) =>
        nodeIds.map((id) => q.eq("id", id)),
      );
      for (const node of nodes) {
        titles.set(`${mindmapNodeType}:${node.id}`, node.title);
        nodeMaps.set(node.id, node.mindmapId);
      }
      // A central topic whose row has not synced is still its map's.
      const unsynced = nodeIds.filter((id) => !nodeMaps.has(id));
      const maps =
        unsynced.length > 0
          ? yield* selectFrom(mindmapsTable, "byId").where((q) =>
              unsynced.map((id) => q.eq("id", id)),
            )
          : [];
      for (const map of maps) {
        titles.set(`${mindmapNodeType}:${map.id}`, "");
        nodeMaps.set(map.id, map.id);
      }
    }

    const backgroundIds = (kind: "project" | "mindmap") => [
      ...new Set(
        links.flatMap((link) =>
          link.parentType === attachmentBackgroundType &&
          link.parentId.startsWith(`${kind}:`)
            ? [link.parentId.slice(kind.length + 1)]
            : [],
        ),
      ),
    ];
    const backgroundTitle = (parentId: string, title: string) =>
      titles.set(`${attachmentBackgroundType}:${parentId}`, title);
    backgroundTitle(timelineBackgroundParentId, "Timeline");
    const backgroundProjectIds = backgroundIds("project");
    if (backgroundProjectIds.length > 0) {
      for (const project of yield* selectFrom(projectsTable, "byId").where(
        (q) => backgroundProjectIds.map((id) => q.eq("id", id)),
      )) {
        backgroundTitle(projectBackgroundParentId(project.id), project.title);
      }
    }
    const backgroundMindmapIds = backgroundIds("mindmap");
    if (backgroundMindmapIds.length > 0) {
      // A map's center topic shares its ID.
      const roots = new Map(
        (yield* selectFrom(mindmapNodesTable, "byId").where((q) =>
          backgroundMindmapIds.map((id) => q.eq("id", id)),
        )).map((root) => [root.id, root]),
      );
      for (const mindmap of yield* selectFrom(mindmapsTable, "byId").where(
        (q) => backgroundMindmapIds.map((id) => q.eq("id", id)),
      )) {
        backgroundTitle(
          mindmapBackgroundParentId(mindmap.id),
          mindmapDisplayTitle(mindmap, roots.get(mindmap.id)) || "Mindmap",
        );
      }
    }

    const result: Record<string, AttachmentUsage[]> = {};
    for (const id of attachmentIds) result[id] = [];
    for (const link of links) {
      if (!isAttachmentParentType(link.parentType)) {
        result[link.attachmentId]?.push({
          parentType: link.parentType,
          parentId: link.parentId,
          title: titles.get(`${link.parentType}:${link.parentId}`) ?? "",
          trashed: false,
        });
        continue;
      }
      const title = titles.get(`${link.parentType}:${link.parentId}`);
      if (link.parentType === mindmapNodeType && title === undefined) continue;
      const mindmapId =
        link.parentType === mindmapNodeType
          ? nodeMaps.get(link.parentId)
          : undefined;
      result[link.attachmentId]?.push({
        parentType: link.parentType,
        parentId: link.parentId,
        title: title ?? "",
        trashed: title === undefined,
        ...(mindmapId === undefined ? {} : { mindmapId }),
      });
    }
    for (const usages of Object.values(result)) {
      usages.sort((a, b) => Number(a.trashed) - Number(b.trashed));
    }
    return result;
  },
});

function* parentExists(parentType: AttachmentParentType, parentId: string) {
  if (parentType === mindmapNodeType) {
    const node = yield* mindmapNodeOrRootById({ id: parentId });
    return !!node && !node.taskId && !node.noteId;
  }
  const table =
    parentType === noteType
      ? notesTable
      : parentType === taskTemplateType
        ? taskTemplatesTable
        : tasksTable;
  return !!(yield* selectFrom(table, "byId")
    .where((q) => q.eq("id", parentId))
    .first());
}

// One link per item and file, so replicas that link the same file to the same
// item create the same row instead of listing the file twice.
function* withLinkIds<T extends Omit<ItemAttachment, "id">>(links: T[]) {
  const ids = yield* genUUIDV5Many(
    itemAttachmentType,
    links.map(
      (link) => `${link.parentType}:${link.parentId}:${link.attachmentId}`,
    ),
  );
  return links.map((link, index) => ({ ...link, id: ids[index]! }));
}

function* linkAttachments(
  parentType: AttachmentParentType,
  parentId: string,
  attachmentIds: readonly string[],
) {
  if (attachmentIds.length === 0) return [];
  const links = yield* itemAttachmentLinks({ parentType, parentId });
  const linked = new Set(links.map((link) => link.attachmentId));
  const missing = [...new Set(attachmentIds)].filter((id) => !linked.has(id));
  if (missing.length === 0) return [];
  const existing = new Set(
    (yield* attachmentsByIds({ ids: missing })).map((file) => file.id),
  );
  const unlinked: Omit<ItemAttachment, "id">[] = [];
  let orderToken = links[links.length - 1]?.orderToken ?? null;
  for (const attachmentId of missing) {
    if (!existing.has(attachmentId)) continue;
    orderToken = generateJitteredKeyBetween(orderToken, null);
    unlinked.push({
      type: itemAttachmentType,
      attachmentId,
      parentType,
      parentId,
      orderToken,
      createdAt: Date.now(),
    });
  }
  const created = yield* withLinkIds(unlinked);
  // Listing a file is never an undo step (see createAttachment).
  if (created.length > 0) {
    yield* withoutUndo(() => upsert(itemAttachmentsTable, created));
  }
  return created;
}

type InlineReferences = { title: string; content?: string };
type CoverableInlineReferences = InlineReferences & {
  coverAttachmentId?: string | null;
};

export function* withAutoCoverAttachment<T extends CoverableInlineReferences>(
  item: T,
  previous?: CoverableInlineReferences,
) {
  if (item.coverAttachmentId !== undefined) return item;

  const currentIds = attachmentIdsInMarkdown(
    `${item.title}\n${item.content ?? ""}`,
  );
  if (currentIds.length === 0) return item;

  const previousIds = previous
    ? attachmentIdsInMarkdown(`${previous.title}\n${previous.content ?? ""}`)
    : [];
  const attachments = new Map(
    (yield* attachmentsByIds({
      ids: [...new Set([...previousIds, ...currentIds])],
    })).map((attachment) => [attachment.id, attachment]),
  );
  if (
    previousIds.some((id) =>
      isImageAttachmentType(attachments.get(id)?.mimeType ?? ""),
    )
  ) {
    return item;
  }

  const coverAttachmentId = currentIds.find((id) =>
    isImageAttachmentType(attachments.get(id)?.mimeType ?? ""),
  );
  return coverAttachmentId ? { ...item, coverAttachmentId } : item;
}

// A file referenced inline is always in the item's list, whichever client or
// API call wrote the reference. Pass `previous` to skip unchanged text.
export function* ensureInlineAttachmentLinks(
  parentType: AttachmentParentType,
  parentId: string,
  item: CoverableInlineReferences,
  previous?: CoverableInlineReferences,
) {
  if (
    !previous ||
    item.title !== previous.title ||
    item.content !== previous.content
  ) {
    const ids = attachmentIdsInMarkdown(`${item.title}\n${item.content ?? ""}`);
    if (ids.length > 0) yield* linkAttachments(parentType, parentId, ids);
  }
  if (item.coverAttachmentId !== previous?.coverAttachmentId) {
    yield* validateCoverAttachment(
      parentType,
      parentId,
      item.coverAttachmentId ?? null,
    );
  }
}

// A comment lists exactly the files its text references, so removing one
// from the text unlinks it. Like any listing change, this is not an undo step.
export function* syncCommentAttachmentLinks(
  commentId: string,
  content: string,
) {
  const links = yield* itemAttachmentLinksOfParents(commentType, [commentId]);
  const referenced = new Set(attachmentIdsInMarkdown(content));
  const stale = links.filter((link) => !referenced.has(link.attachmentId));
  const linked = new Set(links.map((link) => link.attachmentId));
  const missing = [...referenced].filter((id) => !linked.has(id));
  const existing = new Set(
    missing.length > 0
      ? (yield* attachmentsByIds({ ids: missing })).map((file) => file.id)
      : [],
  );
  const unlinked: Omit<ItemAttachment, "id">[] = [];
  let orderToken = links[links.length - 1]?.orderToken ?? null;
  for (const attachmentId of missing) {
    if (!existing.has(attachmentId)) continue;
    orderToken = generateJitteredKeyBetween(orderToken, null);
    unlinked.push({
      type: itemAttachmentType,
      attachmentId,
      parentType: commentType,
      parentId: commentId,
      orderToken,
      createdAt: Date.now(),
    });
  }
  const created = yield* withLinkIds(unlinked);
  if (stale.length === 0 && created.length === 0) return;
  yield* withoutUndo(function* () {
    if (stale.length > 0) {
      yield* deleteRows(
        itemAttachmentsTable,
        stale.map((link) => link.id),
      );
    }
    if (created.length > 0) yield* upsert(itemAttachmentsTable, created);
  });
}

export const createAttachment = action({
  name: "createAttachment",
  args: {
    attachment: v.object({
      id: v.optional(v.string()),
      name: v.string(),
      mimeType: v.string(),
      size: v.number(),
      sha256: v.string(),
      width: v.optional(v.number()),
      height: v.optional(v.number()),
    }),
    parent: v.optional(
      v.object({ parentType: attachmentParentType, parentId: v.string() }),
    ),
  },
  handler: function* createAttachment({ attachment, parent }) {
    const id = attachment.id || uuidv7();
    const problem =
      attachmentRowProblem({ ...attachment, id }) ??
      imageSizeProblem(attachment);
    if (problem) throw new Error(problem);
    if (parent && !(yield* parentExists(parent.parentType, parent.parentId))) {
      throw new Error("Attachment parent not found");
    }
    const row: Attachment = {
      type: attachmentType,
      id,
      name: attachment.name.trim() || "file",
      mimeType: attachment.mimeType || "application/octet-stream",
      size: attachment.size,
      sha256: attachment.sha256,
      createdAt: Date.now(),
      ...(yield* createdByField()),
      ...(attachment.width !== undefined && { width: attachment.width }),
      ...(attachment.height !== undefined && { height: attachment.height }),
    };
    // Undo skips file changes: the text that references a file is not an undo
    // step, so undoing them would leave references with no file or no link.
    yield* withoutUndo(() => insert(attachmentsTable, [row]));
    const [link] = parent
      ? yield* linkAttachments(parent.parentType, parent.parentId, [row.id])
      : [];
    return { attachment: row, link };
  },
});

// Fills in the size of an image that was stored without one.
export const setAttachmentImageSize = action({
  name: "setAttachmentImageSize",
  args: { id: v.string(), width: v.number(), height: v.number() },
  handler: function* setAttachmentImageSize({ id, width, height }) {
    const attachment = yield* attachmentById({ id });
    if (!attachment || attachment.width !== undefined) return;
    const row = { ...attachment, width, height };
    const problem = imageSizeProblem(row);
    if (problem) throw new Error(problem);
    yield* withoutUndo(() => upsert(attachmentsTable, [row]));
  },
});

// Whether files can be listed under this item: it exists, and a mindmap node
// is a topic.
export const attachmentParentExists = selector({
  name: "attachmentParentExists",
  args: { parentType: attachmentParentType, parentId: v.string() },
  handler: function* attachmentParentExists({ parentType, parentId }) {
    return yield* parentExists(parentType, parentId);
  },
});

export const attachToItem = action({
  name: "attachToItem",
  args: {
    attachmentId: v.string(),
    parentType: attachmentParentType,
    parentId: v.string(),
  },
  handler: function* attachToItem({ attachmentId, parentType, parentId }) {
    if (!(yield* parentExists(parentType, parentId))) {
      throw new Error("Attachment parent not found");
    }
    yield* linkAttachments(parentType, parentId, [attachmentId]);
    return (yield* itemAttachmentLinks({ parentType, parentId })).find(
      (link) => link.attachmentId === attachmentId,
    );
  },
});

function* updateItemCoverAttachment(
  parentType: AttachmentParentType,
  parentId: string,
  coverAttachmentId: string | null,
) {
  if (parentType === taskTemplateType) {
    const item = yield* selectFrom(taskTemplatesTable, "byId")
      .where((q) => q.eq("id", parentId))
      .first();
    if (!item) throw new Error("Attachment parent not found");
    yield* upsert(taskTemplatesTable, [{ ...item, coverAttachmentId }]);
    return;
  }
  if (parentType === noteType) {
    const item = yield* selectFrom(notesTable, "byId")
      .where((q) => q.eq("id", parentId))
      .first();
    if (!item) throw new Error("Attachment parent not found");
    yield* upsert(notesTable, [{ ...item, coverAttachmentId }]);
    return;
  }
  if (parentType === mindmapNodeType) {
    const item = yield* mindmapNodeOrRootById({ id: parentId });
    if (!item) throw new Error("Attachment parent not found");
    yield* upsert(mindmapNodesTable, [{ ...item, coverAttachmentId }]);
    return;
  }
  const item = yield* selectFrom(tasksTable, "byId")
    .where((q) => q.eq("id", parentId))
    .first();
  if (!item) throw new Error("Attachment parent not found");
  yield* upsert(tasksTable, [{ ...item, coverAttachmentId }]);
}

// Why an attachment can't be this item's cover, if it can't.
export function* coverAttachmentProblem(
  parentType: AttachmentParentType,
  parentId: string,
  attachmentId: string,
) {
  const attachment = yield* attachmentById({ id: attachmentId });
  if (!attachment || !isImageAttachmentType(attachment.mimeType)) {
    return "Cover must be an image attachment";
  }
  const links = yield* itemAttachmentLinks({ parentType, parentId });
  return links.some((link) => link.attachmentId === attachmentId)
    ? undefined
    : "Cover attachment is not linked to this item";
}

function* validateCoverAttachment(
  parentType: AttachmentParentType,
  parentId: string,
  attachmentId: string | null,
) {
  if (attachmentId === null) return;
  const problem = yield* coverAttachmentProblem(
    parentType,
    parentId,
    attachmentId,
  );
  if (problem) throw new Error(problem);
}

export const setItemCoverAttachment = action({
  name: "setItemCoverAttachment",
  args: {
    parentType: attachmentParentType,
    parentId: v.string(),
    attachmentId: v.union(v.string(), v.null()),
  },
  handler: function* setItemCoverAttachment({
    parentType,
    parentId,
    attachmentId,
  }) {
    yield* validateCoverAttachment(parentType, parentId, attachmentId);
    yield* updateItemCoverAttachment(parentType, parentId, attachmentId);
  },
});

function* clearItemCoverAttachment(
  parentType: AttachmentParentType,
  parentId: string,
  attachmentIds: readonly string[],
) {
  const table =
    parentType === taskTemplateType
      ? taskTemplatesTable
      : parentType === noteType
        ? notesTable
        : parentType === mindmapNodeType
          ? mindmapNodesTable
          : tasksTable;
  const item = yield* selectFrom(table, "byId")
    .where((q) => q.eq("id", parentId))
    .first();
  if (
    item?.coverAttachmentId &&
    attachmentIds.includes(item.coverAttachmentId)
  ) {
    yield* updateItemCoverAttachment(parentType, parentId, null);
  }
}

const withoutInlineReferences = <
  T extends {
    title: string;
    titleDoc?: string;
    content?: string;
    contentDoc?: string;
    coverAttachmentId?: string | null;
  },
>(
  row: T | undefined,
  attachmentIds: readonly string[],
): T | undefined => {
  if (!row) return undefined;
  const referenced = (markdown: string | undefined) =>
    attachmentIdsInMarkdown(markdown ?? "").filter((id) =>
      attachmentIds.includes(id),
    );
  const titleIds = referenced(row.title);
  const contentIds = referenced(row.content);
  const clearCover =
    !!row.coverAttachmentId && attachmentIds.includes(row.coverAttachmentId);
  if (titleIds.length === 0 && contentIds.length === 0 && !clearCover) {
    return undefined;
  }
  return syncItemRichText(row, {
    ...row,
    ...(titleIds.length > 0 && {
      titleDoc: removeRichTextDocAttachments(
        row.titleDoc ?? seedRichTextDoc(row.title, "title"),
        titleIds,
      ),
    }),
    ...(contentIds.length > 0 && {
      contentDoc: removeRichTextDocAttachments(
        row.contentDoc ?? seedRichTextDoc(row.content ?? "", "content"),
        contentIds,
      ),
    }),
    ...(clearCover && { coverAttachmentId: null }),
  });
};

function* removeInlineReferences(
  parentType: LinkOwnerType,
  parentId: string,
  attachmentIds: readonly string[],
) {
  if (parentType === commentType) {
    const comment = yield* selectFrom(commentsTable, "byId")
      .where((q) => q.eq("id", parentId))
      .first();
    if (!comment) return;
    const ids = attachmentIdsInMarkdown(comment.content).filter((id) =>
      attachmentIds.includes(id),
    );
    if (ids.length === 0) return;
    yield* upsert(commentsTable, [
      syncCommentRichText(comment, {
        ...comment,
        contentDoc: removeRichTextDocAttachments(
          comment.contentDoc ?? seedRichTextDoc(comment.content, "content"),
          ids,
        ),
        editedAt: Date.now(),
      }),
    ]);
    return;
  }
  if (parentType === taskTemplateType) {
    const next = withoutInlineReferences(
      yield* selectFrom(taskTemplatesTable, "byId")
        .where((q) => q.eq("id", parentId))
        .first(),
      attachmentIds,
    );
    if (next) yield* upsert(taskTemplatesTable, [next]);
    return;
  }
  if (parentType === mindmapNodeType) {
    const next = withoutInlineReferences(
      yield* selectFrom(mindmapNodesTable, "byId")
        .where((q) => q.eq("id", parentId))
        .first(),
      attachmentIds,
    );
    if (next) yield* upsert(mindmapNodesTable, [next]);
    return;
  }
  if (parentType === noteType) {
    const note = yield* selectFrom(notesTable, "byId")
      .where((q) => q.eq("id", parentId))
      .first();
    if (note) {
      const next = withoutInlineReferences(note, attachmentIds);
      if (next) yield* upsert(notesTable, [next]);
      return;
    }
  } else {
    const task = yield* selectFrom(tasksTable, "byId")
      .where((q) => q.eq("id", parentId))
      .first();
    if (task) {
      const next = withoutInlineReferences(task, attachmentIds);
      if (next) yield* upsert(tasksTable, [next]);
      return;
    }
  }

  // Restoring the item from the trash must not bring the references back.
  const trashed = yield* selectFrom(trashedTasksTable, "byId")
    .where((q) => q.eq("id", parentId))
    .first();
  if (!trashed) return;
  const snapshot = JSON.parse(trashed.snapshot) as TrashSnapshot;
  let next: TrashSnapshot | undefined;
  if ("note" in snapshot) {
    const note = withoutInlineReferences(snapshot.note, attachmentIds);
    if (note) next = { ...snapshot, note };
  } else {
    const task = withoutInlineReferences(snapshot.task, attachmentIds);
    if (task) next = { ...snapshot, task };
  }
  if (next) {
    yield* upsert(trashedTasksTable, [
      { ...trashed, snapshot: JSON.stringify(next) },
    ]);
  }
}

// Removing a file from an item also removes it from the item's description.
// A file nothing lists any more stays: the server deletes it once replicas
// have settled, since another replica may have listed it meanwhile.
export const removeItemAttachment = action({
  name: "removeItemAttachment",
  args: { id: v.string() },
  handler: function* removeItemAttachment({ id }) {
    const link = yield* itemAttachmentById({ id });
    if (!link) return;
    yield* withoutUndo(function* () {
      yield* deleteRows(itemAttachmentsTable, [link.id]);
      if (isAttachmentParentType(link.parentType)) {
        yield* clearItemCoverAttachment(link.parentType, link.parentId, [
          link.attachmentId,
        ]);
      }
      if (link.parentType !== attachmentBackgroundType) {
        yield* removeInlineReferences(link.parentType, link.parentId, [
          link.attachmentId,
        ]);
      }
    });
  },
});

export const deleteAttachments = action({
  name: "deleteAttachments",
  args: { ids: v.array(v.string()) },
  handler: function* deleteAttachments({ ids }) {
    if (ids.length === 0) return;
    const links = yield* linksOfAttachments(ids);
    const parents = new Map<
      string,
      { parentType: LinkOwnerType; parentId: string }
    >();
    for (const { parentType, parentId } of links) {
      // A background's owner clears its own reference to the file.
      if (parentType !== attachmentBackgroundType) {
        parents.set(`${parentType}:${parentId}`, { parentType, parentId });
      }
    }
    yield* withoutUndo(function* () {
      if (links.length > 0) {
        yield* deleteRows(
          itemAttachmentsTable,
          links.map((link) => link.id),
        );
      }
      for (const { parentType, parentId } of parents.values()) {
        if (parentType !== commentType) {
          yield* clearItemCoverAttachment(parentType, parentId, ids);
        }
        yield* removeInlineReferences(parentType, parentId, ids);
      }
      yield* deleteRows(attachmentsTable, ids);
    });
  },
});

// For conversions that replace an item with a new ID.
export function* moveItemAttachments(
  from: { parentType: AttachmentParentType; parentId: string },
  to: { parentType: AttachmentParentType; parentId: string },
) {
  const links = yield* itemAttachmentLinks(from);
  if (links.length === 0) return;
  yield* deleteRows(
    itemAttachmentsTable,
    links.map((link) => link.id),
  );
  yield* upsert(
    itemAttachmentsTable,
    yield* withLinkIds(
      links.map(({ id: _id, ...link }) => ({ ...link, ...to })),
    ),
  );
}

// Generated tasks list the same files as their template.
export function* copyItemAttachments(
  from: { parentType: AttachmentParentType; parentId: string },
  to: { parentType: AttachmentParentType; parentId: string },
) {
  const links = yield* itemAttachmentLinks(from);
  if (links.length === 0) return;
  const now = Date.now();
  yield* upsert(
    itemAttachmentsTable,
    yield* withLinkIds(
      links.map(({ id: _id, ...link }) => ({ ...link, ...to, createdAt: now })),
    ),
  );
}

// Copies of items list the same files as their originals.
export function* copyAttachmentsToItemCopies(
  pairs: readonly {
    parentType: AttachmentParentType;
    originalId: string;
    copyId: string;
  }[],
) {
  const links: ItemAttachment[] = [];
  for (const parentType of [
    taskType,
    taskTemplateType,
    noteType,
    mindmapNodeType,
  ] as const) {
    links.push(
      ...(yield* itemAttachmentLinksOfParents(
        parentType,
        pairs
          .filter((pair) => pair.parentType === parentType)
          .map((pair) => pair.originalId),
      )),
    );
  }
  if (links.length === 0) return;
  const copyIds = new Map(
    pairs.map((pair) => [`${pair.parentType}:${pair.originalId}`, pair.copyId]),
  );
  const now = Date.now();
  yield* upsert(
    itemAttachmentsTable,
    yield* withLinkIds(
      links.flatMap(({ id: _id, ...link }) => {
        const parentId = copyIds.get(`${link.parentType}:${link.parentId}`);
        return parentId ? [{ ...link, parentId, createdAt: now }] : [];
      }),
    ),
  );
}

// Items and comments own files; backgrounds are named by surface instead.
type LinkOwnerType = AttachmentParentType | typeof commentType;

export function* itemAttachmentLinksOfParents(
  parentType: LinkOwnerType,
  parentIds: readonly string[],
) {
  if (parentIds.length === 0) return [];
  return yield* selectFrom(itemAttachmentsTable, "byParentOrder").where((q) =>
    parentIds.map((id) => q.eq("parentType", parentType).eq("parentId", id)),
  );
}

export function* deleteItemAttachmentLinks(
  parentType: LinkOwnerType,
  parentIds: readonly string[],
) {
  const links = yield* itemAttachmentLinksOfParents(parentType, parentIds);
  if (links.length === 0) return;
  yield* deleteRows(
    itemAttachmentsTable,
    links.map((link) => link.id),
  );
}

// Surfaces with a background, named by the link's parentId.
export const timelineBackgroundParentId = "timeline";
export const projectBackgroundParentId = (projectId: string) =>
  `project:${projectId}`;
export const mindmapBackgroundParentId = (mindmapId: string) =>
  `mindmap:${mindmapId}`;
// Stands for the server's photo of the day in a timeline background link. The
// colon keeps it out of ATTACHMENT_ID, so no real file can share it.
export const dailyBackgroundAttachmentId = "unsplash:daily";

function* backgroundLinks(parentIds: readonly string[]) {
  if (parentIds.length === 0) return [];
  return yield* selectFrom(itemAttachmentsTable, "byParentOrder").where((q) =>
    parentIds.map((parentId) =>
      q.eq("parentType", attachmentBackgroundType).eq("parentId", parentId),
    ),
  );
}

// A surface's background is its last background link. Replicas that set one
// concurrently each keep their link, and every replica shows the same one.
export const background = selector({
  name: "background",
  args: { parentId: v.string() },
  handler: function* background({ parentId }) {
    const link = (yield* backgroundLinks([parentId])).at(-1);
    if (!link) return undefined;
    if (
      link.attachmentId === dailyBackgroundAttachmentId &&
      parentId === timelineBackgroundParentId
    ) {
      return { kind: "daily" as const, panelOpacity: link.panelOpacity };
    }
    const preset = presetBackgroundOf(link.attachmentId);
    if (preset) {
      return {
        kind: "preset" as const,
        preset,
        panelOpacity: link.panelOpacity,
      };
    }
    const attachment = yield* attachmentById({ id: link.attachmentId });
    return attachment && isImageAttachmentType(attachment.mimeType)
      ? {
          kind: "attachment" as const,
          attachment,
          panelOpacity: link.panelOpacity,
        }
      : undefined;
  },
});

// Each surface's background image or preset ID, by background parent ID (see
// projectBackgroundParentId), or null.
export const backgroundAttachmentIds = selector({
  name: "backgroundAttachmentIds",
  args: { parentIds: v.array(v.string()) },
  handler: function* backgroundAttachmentIds({ parentIds }) {
    // Later links win, as in background().
    const byParentId = new Map(
      (yield* backgroundLinks(parentIds)).map((link) => [
        link.parentId,
        link.attachmentId,
      ]),
    );
    // Only what background() would show: the file may be gone or not an image.
    const images = new Set(
      (yield* attachmentsByIds({ ids: [...new Set(byParentId.values())] }))
        .filter((attachment) => isImageAttachmentType(attachment.mimeType))
        .map((attachment) => attachment.id),
    );
    return Object.fromEntries(
      parentIds.map((parentId) => {
        const attachmentId = byParentId.get(parentId);
        return [
          parentId,
          attachmentId &&
          (images.has(attachmentId) || presetBackgroundOf(attachmentId))
            ? attachmentId
            : null,
        ];
      }),
    );
  },
});

function* backgroundOwnerExists(parentId: string) {
  if (parentId === timelineBackgroundParentId) return true;
  const separator = parentId.indexOf(":");
  const kind = parentId.slice(0, separator);
  const id = parentId.slice(separator + 1);
  const table =
    kind === "project"
      ? projectsTable
      : kind === "mindmap"
        ? mindmapsTable
        : undefined;
  if (!table) return false;
  return (
    (yield* selectFrom(table, "byId")
      .where((q) => q.eq("id", id))
      .first()) !== undefined
  );
}

export class BackgroundOwnerNotFoundError extends Error {
  constructor() {
    super("Background owner not found");
    this.name = "BackgroundOwnerNotFoundError";
  }
}

export class InvalidBackgroundError extends Error {
  constructor() {
    super("Background must be an image attachment");
    this.name = "InvalidBackgroundError";
  }
}

// Like listing a file under an item, this is not an undo step.
export const setBackground = action({
  name: "setBackground",
  args: { parentId: v.string(), attachmentId: v.union(v.string(), v.null()) },
  handler: function* setBackground({ parentId, attachmentId }) {
    if (!(yield* backgroundOwnerExists(parentId))) {
      throw new BackgroundOwnerNotFoundError();
    }
    if (attachmentId === dailyBackgroundAttachmentId) {
      if (parentId !== timelineBackgroundParentId) {
        throw new InvalidBackgroundError();
      }
    } else if (attachmentId !== null && !presetBackgroundOf(attachmentId)) {
      const attachment = yield* attachmentById({ id: attachmentId });
      if (!attachment || !isImageAttachmentType(attachment.mimeType)) {
        throw new InvalidBackgroundError();
      }
    }
    const links = yield* backgroundLinks([parentId]);
    if (links.length === 1 && links[0]!.attachmentId === attachmentId) return;
    const panelOpacity = links.at(-1)?.panelOpacity;
    yield* withoutUndo(function* () {
      if (links.length > 0) {
        yield* deleteRows(
          itemAttachmentsTable,
          links.map((link) => link.id),
        );
      }
      if (attachmentId === null) return;
      yield* upsert(
        itemAttachmentsTable,
        yield* withLinkIds([
          {
            type: itemAttachmentType,
            attachmentId,
            parentType: attachmentBackgroundType,
            parentId,
            orderToken: generateJitteredKeyBetween(
              links.at(-1)?.orderToken ?? null,
              null,
            ),
            createdAt: Date.now(),
            ...(panelOpacity !== undefined && { panelOpacity }),
          },
        ]),
      );
    });
  },
});

export const setBackgroundPanelOpacity = action({
  name: "setBackgroundPanelOpacity",
  args: { parentId: v.string(), panelOpacity: v.number() },
  handler: function* setBackgroundPanelOpacity({ parentId, panelOpacity }) {
    if (!(panelOpacity >= 0 && panelOpacity <= 1)) {
      throw new Error("Panel opacity must be within 0..1");
    }
    const link = (yield* backgroundLinks([parentId])).at(-1);
    if (!link || link.panelOpacity === panelOpacity) return;
    yield* withoutUndo(function* () {
      yield* upsert(itemAttachmentsTable, [{ ...link, panelOpacity }]);
    });
  },
});

const presetBackgroundIdsMigrationId = "preset-background-ids";

function* allBackgroundLinks() {
  return yield* selectFrom(itemAttachmentsTable, "byParentOrder").where((q) =>
    q.eq("parentType", attachmentBackgroundType),
  );
}

// The presets any surface shows, so the client can keep them offline.
export const presetBackgroundIdsInUse = selector({
  name: "presetBackgroundIdsInUse",
  args: {},
  handler: function* presetBackgroundIdsInUse() {
    const ids = (yield* allBackgroundLinks()).flatMap(
      (link) => presetBackgroundOf(link.attachmentId)?.id ?? [],
    );
    return [...new Set(ids)].sort();
  },
});

// Presets used to be uploaded as files. Each replica rewrites links to such a
// file to its preset ID once. In place, so a removal synced from a device
// that has not migrated still deletes the link. The server sweep deletes the
// files nothing lists anymore.
export const migratePresetBackgroundFiles = action({
  name: "migratePresetBackgroundFiles",
  args: {},
  handler: function* migratePresetBackgroundFiles() {
    const applied = yield* selectFrom(spaceMigrationsTable, "byId")
      .where((q) => q.eq("id", presetBackgroundIdsMigrationId))
      .first();
    if (applied) return;

    const links = yield* allBackgroundLinks();
    const presetOf = new Map(
      (yield* attachmentsByIds({
        ids: [...new Set(links.map((link) => link.attachmentId))],
      })).flatMap((file) => {
        const preset = presetByFileName(file.name);
        return preset ? [[file.id, preset] as const] : [];
      }),
    );
    const migrated = links.flatMap((link) => {
      const preset = presetOf.get(link.attachmentId);
      return preset
        ? [{ ...link, attachmentId: presetBackgroundAttachmentId(preset.id) }]
        : [];
    });
    if (migrated.length > 0) {
      yield* withoutUndo(() => upsert(itemAttachmentsTable, migrated));
    }
    yield* upsert(spaceMigrationsTable, [
      { id: presetBackgroundIdsMigrationId, appliedAt: Date.now() },
    ]);
  },
});

// Goes with its owner's deletion in one undo step, so undoing restores it.
export function* deleteBackgroundLinks(parentIds: readonly string[]) {
  const links = yield* backgroundLinks(parentIds);
  if (links.length === 0) return;
  yield* deleteRows(
    itemAttachmentsTable,
    links.map((link) => link.id),
  );
}
