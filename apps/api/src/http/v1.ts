import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { projectRoutes } from "./v1/projects";
import { spaceRoutes } from "./v1/spaces";
import { sectionRoutes } from "./v1/sections";
import { taskRoutes } from "./v1/tasks";
import { dailyListRoutes } from "./v1/dailyLists";
import { taskTemplateRoutes } from "./v1/taskTemplates";
import { noteRoutes } from "./v1/notes";
import { checklistItemRoutes } from "./v1/checklistItems";
import { stashRoutes } from "./v1/stash";
import { mindmapRoutes } from "./v1/mindmaps";
import { searchRoutes } from "./v1/search";

import type { AttachmentStore } from "../attachments/storage";
import { attachmentRoutes } from "./v1/attachments";
import { authenticateBearerToken } from "../services/authentication";
import { getSpaceDatabase } from "../services/databaseAccess";
import { sendError } from "./errors";
import { generateDueRecurringTasks } from "../services/recurringTasks";
import {
  capturePublicApiProductEvent,
  noopBackendAnalytics,
  type BackendAnalytics,
} from "../analytics";
import { getAuthenticatedRequestUser } from "../services/authentication";

interface V1RoutesOptions {
  analytics?: BackendAnalytics;
  attachmentStorage: AttachmentStore;
}

function getOperationId(request: {
  method: string;
  routeOptions: { schema?: unknown; url?: string };
}) {
  const operationId = (
    request.routeOptions.schema as { operationId?: unknown } | undefined
  )?.operationId;
  return typeof operationId === "string"
    ? operationId
    : `${request.method} ${request.routeOptions.url ?? "unknown"}`;
}

export const v1Routes: FastifyPluginAsyncZod<V1RoutesOptions> = async (
  server,
  { analytics = noopBackendAnalytics, attachmentStorage },
) => {
  server.setErrorHandler((error, _request, reply) => {
    if (error instanceof Error && "validation" in error && error.validation) {
      return reply.code(400).send({
        code: "BAD_REQUEST",
        message: error.message,
      });
    }
    // Raised by the body parser, before any route handler runs.
    if (
      error instanceof Error &&
      "statusCode" in error &&
      error.statusCode === 413
    ) {
      return reply.code(413).send({
        code: "BAD_REQUEST",
        message: error.message,
      });
    }
    throw error;
  });

  server.addHook("preHandler", async (request, reply) => {
    const spaceId = (request.params as { spaceId?: unknown }).spaceId;
    if (typeof spaceId !== "string") return;

    const user = await authenticateBearerToken(request.headers.authorization);
    if (!user) return;

    if (
      request.method === "PATCH" &&
      request.routeOptions.url?.endsWith(
        "/spaces/:spaceId/task-templates/:templateId",
      )
    ) {
      return;
    }

    let db;
    try {
      db = await getSpaceDatabase(spaceId, user.id);
    } catch (error) {
      return sendError(request, reply, error, "Failed to prepare space data");
    }

    try {
      await generateDueRecurringTasks(db);
    } catch (error) {
      request.log.error(error, "Failed to generate recurring tasks");
    }
  });

  server.addHook("onResponse", async (request, reply) => {
    const user = getAuthenticatedRequestUser(request);
    if (!user) return;

    const operation = getOperationId(request);
    analytics.capture({
      name: "public_api_used",
      distinctId: user.id,
      properties: {
        method: request.method,
        operation,
        status_class: `${Math.floor(reply.statusCode / 100)}xx`,
      },
    });
    capturePublicApiProductEvent(analytics, {
      distinctId: user.id,
      operation,
      statusCode: reply.statusCode,
    });
  });

  server.register(spaceRoutes);
  server.register(projectRoutes);
  server.register(sectionRoutes);
  server.register(taskRoutes, { analytics });
  server.register(dailyListRoutes);
  server.register(taskTemplateRoutes);
  server.register(noteRoutes);
  server.register(checklistItemRoutes, { analytics });
  server.register(stashRoutes);
  server.register(mindmapRoutes);
  server.register(searchRoutes);

  server.register(attachmentRoutes, { storage: attachmentStorage });
};
