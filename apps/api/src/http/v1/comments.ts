import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticateRequest } from "../../services/authentication";
import {
  createComment,
  deleteComment,
  listComments,
  updateComment,
} from "../../services/comments";
import { sendError as handleError, unauthorized } from "../errors";
import {
  CommentParamsSchema,
  CommentResponseSchema,
  CommentsResponseSchema,
  CreateCommentBodySchema,
  ErrorResponseSchema,
  ListCommentsQuerySchema,
  UpdateCommentBodySchema,
} from "../schemas";

const errorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  403: ErrorResponseSchema,
  404: ErrorResponseSchema,
  500: ErrorResponseSchema,
};

const SpaceParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
});

export const commentRoutes: FastifyPluginAsyncZod = async (server) => {
  server.get(
    "/spaces/:spaceId/comments",
    {
      schema: {
        operationId: "listComments",
        summary: "List the comments on a task, template, note, or topic",
        tags: ["Comments"],
        security: [{ bearerAuth: [] }],
        params: SpaceParamsSchema,
        querystring: ListCommentsQuerySchema,
        response: { 200: CommentsResponseSchema, ...errorResponses },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request);
      if (!user) return unauthorized(reply);
      try {
        const comments = await listComments({
          spaceId: request.params.spaceId,
          userId: user.id,
          parent: request.query,
        });
        return reply.code(200).send({ comments });
      } catch (error) {
        return handleError(request, reply, error, "Failed to list comments");
      }
    },
  );

  server.post(
    "/spaces/:spaceId/comments",
    {
      schema: {
        operationId: "createComment",
        summary: "Comment on a task, template, note, or topic",
        tags: ["Comments"],
        security: [{ bearerAuth: [] }],
        params: SpaceParamsSchema,
        body: CreateCommentBodySchema,
        response: { 201: CommentResponseSchema, ...errorResponses },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request);
      if (!user) return unauthorized(reply);
      const { parentType, parentId, content, replyToId } = request.body;
      try {
        const comment = await createComment({
          spaceId: request.params.spaceId,
          userId: user.id,
          parent: { parentType, parentId },
          content,
          replyToId,
        });
        return reply.code(201).send({ comment });
      } catch (error) {
        return handleError(request, reply, error, "Failed to create comment");
      }
    },
  );

  server.patch(
    "/spaces/:spaceId/comments/:commentId",
    {
      schema: {
        operationId: "updateComment",
        summary: "Edit a comment",
        tags: ["Comments"],
        security: [{ bearerAuth: [] }],
        params: CommentParamsSchema,
        body: UpdateCommentBodySchema,
        response: { 200: CommentResponseSchema, ...errorResponses },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request);
      if (!user) return unauthorized(reply);
      try {
        const comment = await updateComment({
          spaceId: request.params.spaceId,
          userId: user.id,
          commentId: request.params.commentId,
          content: request.body.content,
        });
        return reply.code(200).send({ comment });
      } catch (error) {
        return handleError(request, reply, error, "Failed to update comment");
      }
    },
  );

  server.delete(
    "/spaces/:spaceId/comments/:commentId",
    {
      schema: {
        operationId: "deleteComment",
        summary: "Delete a comment",
        tags: ["Comments"],
        security: [{ bearerAuth: [] }],
        params: CommentParamsSchema,
        response: { 204: z.null(), ...errorResponses },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request);
      if (!user) return unauthorized(reply);
      try {
        await deleteComment({
          spaceId: request.params.spaceId,
          userId: user.id,
          commentId: request.params.commentId,
        });
        return reply.code(204).send(null);
      } catch (error) {
        return handleError(request, reply, error, "Failed to delete comment");
      }
    },
  );
};
