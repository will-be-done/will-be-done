import { asyncDispatch, selectAsync } from "@will-be-done/hyperdb";
import {
  attachmentParentExists,
  type Comment,
  commentById,
  type CommentParentType,
  createComment as createCommentAction,
  deleteComments,
  itemComments,
  updateComment as updateCommentAction,
} from "@will-be-done/slices/space";
import { getSpaceDatabase } from "./databaseAccess";
import { ResourceNotFoundError } from "./errors";

type SpaceDatabase = Awaited<ReturnType<typeof getSpaceDatabase>>;
type Parent = { parentType: CommentParentType; parentId: string };
type Space = { spaceId: string; userId: string };

export type PublicComment = Pick<
  Comment,
  "id" | "parentType" | "parentId" | "content" | "createdAt"
> & { createdBy: string | null };

const toPublicComment = ({
  id,
  parentType,
  parentId,
  content,
  createdBy,
  createdAt,
}: Comment): PublicComment => ({
  id,
  parentType,
  parentId,
  content,
  createdBy: createdBy ?? null,
  createdAt,
});

const parentNames = {
  task: "Task",
  template: "Task template",
  note: "Note",
  mindmapNode: "Mindmap topic",
} as const;

async function requireParent(db: SpaceDatabase, parent: Parent) {
  if (
    !(await selectAsync(db, { selector: attachmentParentExists, args: parent }))
  ) {
    throw new ResourceNotFoundError(parentNames[parent.parentType]);
  }
}

async function requireComment(db: SpaceDatabase, commentId: string) {
  const comment = await selectAsync(db, {
    selector: commentById,
    args: { id: commentId },
  });
  if (!comment) throw new ResourceNotFoundError("Comment");
  return comment;
}

export async function listComments({
  spaceId,
  userId,
  parent,
}: Space & { parent: Parent }): Promise<PublicComment[]> {
  const db = await getSpaceDatabase(spaceId, userId);
  await requireParent(db, parent);
  return (await selectAsync(db, { selector: itemComments, args: parent })).map(
    toPublicComment,
  );
}

export async function createComment({
  spaceId,
  userId,
  parent,
  content,
}: Space & { parent: Parent; content: string }): Promise<PublicComment> {
  const db = await getSpaceDatabase(spaceId, userId);
  await requireParent(db, parent);
  return toPublicComment(
    await asyncDispatch(db, createCommentAction({ ...parent, content })),
  );
}

export async function updateComment({
  spaceId,
  userId,
  commentId,
  content,
}: Space & { commentId: string; content: string }): Promise<PublicComment> {
  const db = await getSpaceDatabase(spaceId, userId);
  await requireComment(db, commentId);
  return toPublicComment(
    await asyncDispatch(
      db,
      updateCommentAction({ id: commentId, comment: { content } }),
    ),
  );
}

export async function deleteComment({
  spaceId,
  userId,
  commentId,
}: Space & { commentId: string }): Promise<void> {
  const db = await getSpaceDatabase(spaceId, userId);
  await requireComment(db, commentId);
  await asyncDispatch(db, deleteComments({ ids: [commentId] }));
}
