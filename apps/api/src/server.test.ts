import { describe, expect, test } from "bun:test";
import { DB } from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { createAppRouter } from "./appRouter";
import { createServer } from "./server";

describe("API documentation", () => {
  test("serves the OpenAPI document through Scalar", async () => {
    const appRouter = createAppRouter({
      mainDB: new DB(new BptreeInmemDriver()),
      captchaConfig: null,
    });
    const server = createServer({
      appRouter,
      logger: false,
      serveFrontend: false,
    });

    try {
      await server.ready();

      const docsResponse = await server.inject({
        method: "GET",
        url: "/api/docs/",
      });
      const openApiResponse = await server.inject({
        method: "GET",
        url: "/api/openapi.json",
      });
      const scalarOpenApiResponse = await server.inject({
        method: "GET",
        url: "/api/docs/openapi.json",
      });
      const badRequestResponse = await server.inject({
        method: "POST",
        url: "/api/v1/spaces",
        payload: {},
      });

      expect(docsResponse.statusCode).toBe(200);
      expect(docsResponse.headers["content-type"]).toContain("text/html");
      expect(docsResponse.body).toContain("Scalar");
      expect(docsResponse.body).toContain("auth_token");
      expect(docsResponse.body).toContain(
        '"preferredSecurityScheme": "bearerAuth"',
      );
      expect(docsResponse.body).toContain("./openapi.json");

      expect(scalarOpenApiResponse.statusCode).toBe(200);
      expect(openApiResponse.statusCode).toBe(200);
      const openApiDocument = openApiResponse.json();
      expect(scalarOpenApiResponse.json()).toMatchObject({
        openapi: openApiDocument.openapi,
        paths: openApiDocument.paths,
      });
      expect(openApiDocument).toMatchObject({
        openapi: "3.1.0",
        info: {
          title: "Will Be Done API",
        },
      });
      expect(openApiDocument.paths).toMatchObject({
        "/api/v1/spaces/{spaceId}": { get: { operationId: "getSpace" } },
        "/api/v1/spaces/{spaceId}/projects/{projectId}": {
          get: { operationId: "getProject" },
        },
        "/api/v1/spaces/{spaceId}/sections/{sectionId}": {
          get: { operationId: "getProjectSection" },
        },
        "/api/v1/spaces/{spaceId}/tasks": {
          get: { operationId: "listTasks" },
        },
        "/api/v1/spaces/{spaceId}/daily-lists": {
          get: { operationId: "listDailyLists" },
        },
        "/api/v1/spaces/{spaceId}/scheduled-tasks": {
          get: { operationId: "listScheduledTasks" },
        },
        "/api/v1/spaces/{spaceId}/stash/tasks": {
          get: { operationId: "listStashTasks" },
          post: { operationId: "createStashTask" },
        },
        "/api/v1/spaces/{spaceId}/stash/tasks/{taskId}": {
          put: { operationId: "putTaskInStash" },
          delete: { operationId: "removeTaskFromStash" },
        },
      });
      expect(
        openApiDocument.paths["/api/v1/spaces/{spaceId}/tasks"].get.parameters
          .map((parameter: { name: string }) => parameter.name)
          .sort(),
      ).toEqual(["cursor", "limit", "spaceId"]);
      expect(
        openApiDocument.paths[
          "/api/v1/spaces/{spaceId}/sections/{sectionId}/items"
        ].get.tags,
      ).toEqual(["Project sections"]);
      expect(
        openApiDocument.paths[
          "/api/v1/spaces/{spaceId}/stash/tasks"
        ].get.parameters
          .map((parameter: { name: string }) => parameter.name)
          .sort(),
      ).toEqual(["spaceId", "state"]);
      expect(
        openApiDocument.paths["/api/v1/spaces/{spaceId}/stash/tasks"].get.tags,
      ).toEqual(["Stash"]);
      expect(
        openApiDocument.paths["/api/v1/spaces/{spaceId}/stash/tasks/{taskId}"]
          .put.tags,
      ).toEqual(["Stash"]);
      expect(JSON.stringify(openApiDocument.paths)).not.toContain(
        '"tags":["Items"]',
      );
      expect(badRequestResponse.statusCode).toBe(400);
      expect(badRequestResponse.json()).toMatchObject({
        code: "BAD_REQUEST",
        message: expect.any(String),
      });

      const invalidRuleResponse = await server.inject({
        method: "POST",
        url: "/api/v1/spaces/space-1/sections/section-1/task-templates",
        payload: { title: "Invalid", repeatRule: "not-an-rrule" },
      });
      expect(invalidRuleResponse.statusCode).toBe(400);

      const invalidRangeResponse = await server.inject({
        method: "GET",
        url: "/api/v1/spaces/space-1/daily-lists?from=2026-08-10&to=2026-08-01",
      });
      expect(invalidRangeResponse.statusCode).toBe(400);

      const methods = new Set([
        "get",
        "post",
        "put",
        "patch",
        "delete",
        "options",
        "head",
      ]);
      for (const path of Object.values(
        openApiDocument.paths as Record<string, Record<string, unknown>>,
      )) {
        for (const [method, value] of Object.entries(path)) {
          if (!methods.has(method)) continue;
          const operation = value as {
            parameters?: unknown;
            requestBody?: unknown;
            responses: Record<string, unknown>;
          };
          const requiresBadRequest =
            method !== "get" ||
            operation.parameters !== undefined ||
            operation.requestBody !== undefined;
          if (!requiresBadRequest) continue;

          expect(JSON.stringify(operation.responses["400"])).toContain(
            "BAD_REQUEST",
          );
        }
      }
    } finally {
      await server.close();
    }
  });
});

test("the public frontend route opts out of the API limit", async () => {
  const server = createServer({
    appRouter: createAppRouter({
      mainDB: new DB(new BptreeInmemDriver()),
      captchaConfig: null,
    }),
    logger: false,
    rateLimit: {
      backend: "memory",
      globalOverride: { max: 1, timeWindow: 60_000 },
    },
  });

  try {
    for (let i = 0; i < 3; i++) {
      expect(
        (await server.inject("/emoji/does-not-exist.webp")).statusCode,
      ).toBe(404);
    }
    expect((await server.inject("/api/health")).statusCode).toBe(200);
    expect((await server.inject("/api/health")).statusCode).toBe(429);
  } finally {
    await server.close();
  }
});
