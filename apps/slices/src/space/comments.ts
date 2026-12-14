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
import { attachmentParentExists } from "./attachments";
import { syncCommentRichText } from "./richTextItems";
import {
  type Comment,
  commentParentType,
  type CommentParentType,
  commentsTable,
  commentType,
} from "./tables";

type CommentParent = { parentType: CommentParentType; parentId: string };

export const commentById = selector({
  name: "commentById",
  args: { id: v.string() },
  handler: function* commentById({ id }) {
    return (yield* selectFrom(commentsTable, "byId")
      .where((q) => q.eq("id", id))
      .first()) as Comment | undefined;
  },
});

// An item's comments, oldest first.
export const itemComments = selector({
  name: "itemComments",
  args: { parentType: commentParentType, parentId: v.string() },
  handler: function* itemComments({ parentType, parentId }) {
    return yield* selectFrom(commentsTable, "byParentCreatedAt").where((q) =>
      q.eq("parentType", parentType).eq("parentId", parentId),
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
  },
  handler: function* createComment({
    parentType,
    parentId,
    id = uuidv7(),
    content = "",
    contentDoc,
  }) {
    if (!(yield* attachmentParentExists({ parentType, parentId }))) {
      throw new Error("Comment parent not found");
    }
    const empty: Comment = {
      type: commentType,
      id,
      parentType,
      parentId,
      content: "",
      createdAt: Date.now(),
      ...(yield* createdByField()),
    };
    const comment = syncCommentRichText(empty, {
      ...empty,
      content,
      ...(contentDoc === undefined ? {} : { contentDoc }),
    });
    if (!comment.content.trim()) throw new Error("Comment is empty");
    yield* insert(commentsTable, [comment]);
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
    const next = syncCommentRichText(current, { ...current, ...comment });
    yield* upsert(commentsTable, [next]);
    return next;
  },
});

export const deleteComments = action({
  name: "deleteComments",
  args: { ids: v.array(v.string()) },
  handler: function* deleteComments({ ids }) {
    if (ids.length > 0) yield* deleteRows(commentsTable, ids);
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
  yield* deleteRows(
    commentsTable,
    comments.map((comment) => comment.id),
  );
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

export function* hasItemComments({ parentType, parentId }: CommentParent) {
  return (
    (yield* selectFrom(commentsTable, "byParentCreatedAt")
      .where((q) => q.eq("parentType", parentType).eq("parentId", parentId))
      .first()) !== undefined
  );
}
