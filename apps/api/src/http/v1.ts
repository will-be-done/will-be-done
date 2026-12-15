import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { projectRoutes } from "./v1/projects";
import { projectFolderRoutes } from "./v1/projectFolders";
import { spaceRoutes } from "./v1/spaces";
import { sectionRoutes } from "./v1/sections";
import { taskRoutes } from "./v1/tasks";
import { dailyListRoutes } from "./v1/dailyLists";
import { taskTemplateRoutes } from "./v1/taskTemplates";
import { noteRoutes } from "./v1/notes";
import { checklistItemRoutes } from "./v1/checklistItems";
import { commentRoutes } from "./v1/comments";
import { stashRoutes } from "./v1/stash";
import { mindmapRoutes } from "./v1/mindmaps";
import { searchRoutes } from "./v1/search";

import type { AttachmentStore } from "../attachments/storage";
import { attachmentRoutes } from "./v1/attachments";
import {
  authenticateRequest,
  getAuthenticatedRequestUser,
} from "../services/authentication";
import { spaceDBConfig } from "../db/configs";
import { getHyperDB } from "../db/db";
import { getSpaceRole, SpaceReadOnlyError } from "../services/databaseAccess";
import { canWrite } from "@will-be-done/slices/user";
import { sendError } from "./errors";
import { asyncDispatch } from "@will-be-done/hyperdb";
import { generateTasksFromTemplates } from "@will-be-done/slices/space";
import { recordMemberProfileIfChanged } from "../sharing/memberProfiles";
import { getEnvConfig } from "../env";
import {
  capturePublicApiProductEvent,
  noopBackendAnalytics,
  type BackendAnalytics,
} from "../analytics";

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

// Per process, not synced: a recurrence check is only an optimization, and a
// synced checkpoint would make every check a write that every device downloads.
const lastRecurrenceCheckAt = new WeakMap<object, number>();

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

  // Before validation, so a viewer's write is refused whatever its body.
  server.addHook("preValidation", async (request, reply) => {
    const spaceId = (request.params as { spaceId?: unknown }).spaceId;
    if (typeof spaceId !== "string") return;

    const user = await authenticateRequest(request);
    if (!user) return;

    // Renaming and deleting a space check their own role rules.
    const write =
      request.method !== "GET" &&
      request.method !== "HEAD" &&
      request.routeOptions.url?.endsWith("/spaces/:spaceId") !== true;
    let db;
    let role;
    try {
      role = await getSpaceRole(spaceId, user.id);
      if (write && !canWrite(role)) throw new SpaceReadOnlyError();
      // Generated tasks keep their template's creator, so no user trait.
      db = (await getHyperDB(spaceDBConfig(spaceId))).db;
      await recordMemberProfileIfChanged(db, user);
    } catch (error) {
      return sendError(request, reply, error, "Failed to prepare space data");
    }
    // A viewer can't write the tasks a recurrence check would generate.
    if (!canWrite(role)) return;
    if (
      request.method === "PATCH" &&
      request.routeOptions.url?.endsWith(
        "/spaces/:spaceId/task-templates/:templateId",
      )
    ) {
      return;
    }

    const now = Date.now();
    const lastCheckAt = lastRecurrenceCheckAt.get(db);
    if (
      lastCheckAt !== undefined &&
      now - lastCheckAt < getEnvConfig().WBD_TASK_GENERATION_INTERVAL_MS
    ) {
      return;
    }
    lastRecurrenceCheckAt.set(db, now);

    // Reads every template of the space; a space holds tens of templates and
    // each one checks at most two weeks of occurrences.
    try {
      await asyncDispatch(db, generateTasksFromTemplates({ toDate: now }));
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
  server.register(projectFolderRoutes);
  server.register(sectionRoutes);
  server.register(taskRoutes, { analytics });
  server.register(dailyListRoutes);
  server.register(taskTemplateRoutes);
  server.register(noteRoutes);
  server.register(checklistItemRoutes, { analytics });
  server.register(commentRoutes);
  server.register(stashRoutes);
  server.register(mindmapRoutes);
  server.register(searchRoutes);

  server.register(attachmentRoutes, { storage: attachmentStorage });
};
