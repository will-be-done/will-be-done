import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticateRequest } from "../../services/authentication";
import {
  createSpaceProjectFolder,
  deleteSpaceProjectFolder,
  getSpaceProjectFolder,
  listSpaceProjectFolders,
  updateSpaceProjectFolder,
} from "../../services/projectFolders";
import {
  CreateProjectFolderBodySchema,
  ErrorResponseSchema,
  ListProjectFoldersResponseSchema,
  ListProjectsParamsSchema,
  ProjectFolderParamsSchema,
  ProjectFolderResponseSchema,
  UpdateProjectFolderBodySchema,
} from "../schemas";
import { unauthorized } from "../errors";
import { sendProjectError } from "./projects";

const errorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  403: ErrorResponseSchema,
  404: ErrorResponseSchema,
  409: ErrorResponseSchema,
  500: ErrorResponseSchema,
};

export const projectFolderRoutes: FastifyPluginAsyncZod = async (server) => {
  server.get(
    "/spaces/:spaceId/project-folders",
    {
      schema: {
        operationId: "listProjectFolders",
        summary: "List project folders",
        description:
          "Returns the folders that group projects in the sidebar, depth-first in sidebar order.",
        tags: ["Projects"],
        security: [{ bearerAuth: [] }],
        params: ListProjectsParamsSchema,
        response: { 200: ListProjectFoldersResponseSchema, ...errorResponses },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request);
      if (!user) return unauthorized(reply);
      try {
        const folders = await listSpaceProjectFolders({
          spaceId: request.params.spaceId,
          userId: user.id,
        });
        return reply.code(200).send({ folders });
      } catch (error) {
        return sendProjectError(
          request,
          reply,
          error,
          "Failed to list project folders",
        );
      }
    },
  );

  server.post(
    "/spaces/:spaceId/project-folders",
    {
      schema: {
        operationId: "createProjectFolder",
        summary: "Create a project folder",
        tags: ["Projects"],
        security: [{ bearerAuth: [] }],
        params: ListProjectsParamsSchema,
        body: CreateProjectFolderBodySchema,
        response: { 201: ProjectFolderResponseSchema, ...errorResponses },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request);
      if (!user) return unauthorized(reply);
      try {
        const folder = await createSpaceProjectFolder({
          spaceId: request.params.spaceId,
          userId: user.id,
          ...request.body,
        });
        return reply.code(201).send({ folder });
      } catch (error) {
        return sendProjectError(
          request,
          reply,
          error,
          "Failed to create project folder",
        );
      }
    },
  );

  server.get(
    "/spaces/:spaceId/project-folders/:folderId",
    {
      schema: {
        operationId: "getProjectFolder",
        summary: "Get a project folder",
        tags: ["Projects"],
        security: [{ bearerAuth: [] }],
        params: ProjectFolderParamsSchema,
        response: { 200: ProjectFolderResponseSchema, ...errorResponses },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request);
      if (!user) return unauthorized(reply);
      try {
        const folder = await getSpaceProjectFolder({
          spaceId: request.params.spaceId,
          folderId: request.params.folderId,
          userId: user.id,
        });
        return reply.code(200).send({ folder });
      } catch (error) {
        return sendProjectError(
          request,
          reply,
          error,
          "Failed to get project folder",
        );
      }
    },
  );

  server.patch(
    "/spaces/:spaceId/project-folders/:folderId",
    {
      schema: {
        operationId: "updateProjectFolder",
        summary: "Update a project folder",
        tags: ["Projects"],
        security: [{ bearerAuth: [] }],
        params: ProjectFolderParamsSchema,
        body: UpdateProjectFolderBodySchema,
        response: { 200: ProjectFolderResponseSchema, ...errorResponses },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request);
      if (!user) return unauthorized(reply);
      try {
        const folder = await updateSpaceProjectFolder({
          spaceId: request.params.spaceId,
          folderId: request.params.folderId,
          userId: user.id,
          updates: request.body,
        });
        return reply.code(200).send({ folder });
      } catch (error) {
        return sendProjectError(
          request,
          reply,
          error,
          "Failed to update project folder",
        );
      }
    },
  );

  server.delete(
    "/spaces/:spaceId/project-folders/:folderId",
    {
      schema: {
        operationId: "deleteProjectFolder",
        summary: "Delete a project folder",
        description:
          "Deletes the folder. Its folders and projects move into its place.",
        tags: ["Projects"],
        security: [{ bearerAuth: [] }],
        params: ProjectFolderParamsSchema,
        response: { 204: z.null(), ...errorResponses },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request);
      if (!user) return unauthorized(reply);
      try {
        await deleteSpaceProjectFolder({
          spaceId: request.params.spaceId,
          folderId: request.params.folderId,
          userId: user.id,
        });
        return reply.code(204).send(null);
      } catch (error) {
        return sendProjectError(
          request,
          reply,
          error,
          "Failed to delete project folder",
        );
      }
    },
  );
};
