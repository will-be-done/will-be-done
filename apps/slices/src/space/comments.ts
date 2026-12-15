import {
  deleteRows,
  insert,
  selectFrom,
  upsert,
  v,
} from "@will-be-done/hyperdb";
import { uuidv7 } from "uuidv7";
import { action, selector } from "../builders";
import { createdByField } from "../traits";
import {
  attachmentParentExists,
  deleteItemAttachmentLinks,
  syncCommentAttachmentLinks,
} from "./attachments";
import { syncCommentRichText } from "./richTextItems";
import {
  type Comment,
  commentParentType,
  type CommentParentType,
  commentsTable,
  commentType,
} from "./tables";

type CommentParent = { parentType: CommentParentType; parentId: string };

// Text can be non-blank yet derive empty Markdown, such as an empty link.
export class EmptyCommentError extends Error {
  constructor() {
    super("Comment is empty");
    this.name = "EmptyCommentError";
  }
}

const assertNotEmpty = (comment: Comment) => {
  if (!comment.content.trim()) throw new EmptyCommentError();
};

export const commentById = selector({
  name: "commentById",
  args: { id: v.string() },
  handler: function* commentById({ id }) {
    return (yield* selectFrom(commentsTable, "byId")
      .where((q) => q.eq("id", id))
      .first()) as Comment | undefined;
  },
});

// An item's comments, oldest first. A reply whose comment is gone, deleted
// while another device replied, is left out.
export const itemComments = selector({
  name: "itemComments",
  args: { parentType: commentParentType, parentId: v.string() },
  handler: function* itemComments({ parentType, parentId }) {
    const comments = yield* selectFrom(
      commentsTable,
      "byParentCreatedAt",
    ).where((q) => q.eq("parentType", parentType).eq("parentId", parentId));
    const topLevel = new Set(
      comments.filter((c) => c.replyToId === undefined).map((c) => c.id),
    );
    return comments.filter(
      (c) => c.replyToId === undefined || topLevel.has(c.replyToId),
    );
  },
});

export const createComment = action({
  name: "createComment",
  args: {
    parentType: commentParentType,
    parentId: v.string(),
    id: v.optional(v.string()),
    content: v.optional(v.string()),
    contentDoc: v.optional(v.string()),
    replyToId: v.optional(v.string()),
  },
  handler: function* createComment({
    parentType,
    parentId,
    id = uuidv7(),
    content = "",
    contentDoc,
    replyToId,
  }) {
    if (!(yield* attachmentParentExists({ parentType, parentId }))) {
      throw new Error("Comment parent not found");
    }
    let threadId: string | undefined;
    if (replyToId !== undefined) {
      const target = yield* commentById({ id: replyToId });
      if (
        !target ||
        target.parentType !== parentType ||
        target.parentId !== parentId
      ) {
        throw new Error("Replied comment not found");
      }
      // Replying to a reply answers its top-level comment.
      threadId = target.replyToId ?? target.id;
    }
    const empty: Comment = {
      type: commentType,
      id,
      parentType,
      parentId,
      content: "",
      createdAt: Date.now(),
      ...(threadId === undefined ? {} : { replyToId: threadId }),
      ...(yield* createdByField()),
    };
    const comment = syncCommentRichText(empty, {
      ...empty,
      content,
      ...(contentDoc === undefined ? {} : { contentDoc }),
    });
    assertNotEmpty(comment);
    yield* insert(commentsTable, [comment]);
    yield* syncCommentAttachmentLinks(comment.id, comment.content);
    return comment;
  },
});

export const updateComment = action({
  name: "updateComment",
  args: {
    id: v.string(),
    comment: v.partial(
      v.object({ content: v.string(), contentDoc: v.string() }),
    ),
  },
  handler: function* updateComment({ id, comment }) {
    const current = yield* commentById({ id });
    if (!current) throw new Error("Comment not found");
    const synced = syncCommentRichText(current, { ...current, ...comment });
    assertNotEmpty(synced);
    const textChanged = synced.content !== current.content;
    if (!textChanged && synced.contentDoc === current.contentDoc) {
      return current;
    }
    const next = textChanged ? { ...synced, editedAt: Date.now() } : synced;
    yield* upsert(commentsTable, [next]);
    yield* syncCommentAttachmentLinks(next.id, next.content);
    return next;
  },
});

// Deleting a comment deletes its replies.
export const deleteComments = action({
  name: "deleteComments",
  args: { ids: v.array(v.string()) },
  handler: function* deleteComments({ ids }) {
    if (ids.length === 0) return;
    const comments = yield* selectFrom(commentsTable, "byId").where((q) =>
      ids.map((id) => q.eq("id", id)),
    );
    const deleted = new Set(ids);
    const parentsByType = new Map<CommentParentType, Set<string>>();
    for (const { parentType, parentId } of comments) {
      const parents = parentsByType.get(parentType) ?? new Set<string>();
      parents.add(parentId);
      parentsByType.set(parentType, parents);
    }
    for (const [parentType, parentIds] of parentsByType) {
      for (const sibling of yield* commentsOfParents(parentType, [
        ...parentIds,
      ])) {
        if (sibling.replyToId !== undefined && deleted.has(sibling.replyToId)) {
          deleted.add(sibling.id);
        }
      }
    }
    // In the same undo step, so undo lists the comment's files again.
    yield* deleteItemAttachmentLinks(commentType, [...deleted]);
    yield* deleteRows(commentsTable, [...deleted]);
  },
});

function* commentsOfParents(
  parentType: CommentParentType,
  parentIds: readonly string[],
) {
  if (parentIds.length === 0) return [];
  return yield* selectFrom(commentsTable, "byParentCreatedAt").where((q) =>
    parentIds.map((id) => q.eq("parentType", parentType).eq("parentId", id)),
  );
}

// For items deleted for good; trashed items keep theirs until purged.
export function* deleteItemComments(
  parentType: CommentParentType,
  parentIds: readonly string[],
) {
  const comments = yield* commentsOfParents(parentType, parentIds);
  if (comments.length === 0) return;
  const ids = comments.map((comment) => comment.id);
  yield* deleteItemAttachmentLinks(commentType, ids);
  yield* deleteRows(commentsTable, ids);
}

// For conversions that replace an item with a new ID.
export function* moveItemComments(from: CommentParent, to: CommentParent) {
  const comments = yield* commentsOfParents(from.parentType, [from.parentId]);
  if (comments.length === 0) return;
  yield* upsert(
    commentsTable,
    comments.map((comment) => ({ ...comment, ...to })),
  );
}

// For a topic rebuilt under a new ID, such as a cut into another mindmap.
export function* moveCommentsToCopies(
  parentType: CommentParentType,
  pairs: readonly { originalId: string; copyId: string }[],
) {
  const copyOf = new Map(pairs.map((pair) => [pair.originalId, pair.copyId]));
  const comments = yield* commentsOfParents(parentType, [...copyOf.keys()]);
  if (comments.length === 0) return;
  yield* upsert(
    commentsTable,
    comments.map((comment) => ({
      ...comment,
      parentId: copyOf.get(comment.parentId)!,
    })),
  );
}

export function* hasItemComments({ parentType, parentId }: CommentParent) {
  return (
    (yield* selectFrom(commentsTable, "byParentCreatedAt")
      .where((q) => q.eq("parentType", parentType).eq("parentId", parentId))
      .first()) !== undefined
  );
}
