import { describe, expect, test } from "vitest";
import * as Sentry from "@sentry/bun";
import fastify from "fastify";
import { DB, execSync, syncDispatch } from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { getSentryConfig, setupSentryErrorHandler } from "./instrument";
import { authenticateRequest } from "./services/authentication";
import { ResourceNotFoundError } from "./services/errors";
import { register, tokensTable, usersTable } from "./slices/authSlice";

describe("Sentry configuration", () => {
  test("is disabled without a WBD_SENTRY_DSN", () => {
    expect(getSentryConfig({})).toBeUndefined();
    expect(getSentryConfig({ WBD_SENTRY_DSN: "  " })).toBeUndefined();
  });

  test("uses only WBD-prefixed Sentry settings", () => {
    expect(
      getSentryConfig({
        SENTRY_DSN: "https://ignored@example.com/1",
        WBD_SENTRY_DSN: " https://public@example.com/2 ",
        WBD_SENTRY_ENVIRONMENT: " staging ",
        WBD_SENTRY_RELEASE: " api@abc123 ",
        WBD_SENTRY_TRACES_SAMPLE_RATE: " 0.25 ",
        WBD_SENTRY_DEBUG: "true",
      }),
    ).toEqual({
      dsn: "https://public@example.com/2",
      environment: "staging",
      release: "api@abc123",
      tracesSampleRate: 0.25,
      debug: true,
    });
  });

  test("samples 10 percent of traces by default", () => {
    expect(
      getSentryConfig({ WBD_SENTRY_DSN: "https://public@example.com/2" }),
    ).toMatchObject({ tracesSampleRate: 0.1, debug: false });
  });

  test("accepts zero to disable tracing", () => {
    expect(
      getSentryConfig({
        WBD_SENTRY_DSN: "https://public@example.com/2",
        WBD_SENTRY_TRACES_SAMPLE_RATE: "0",
      }),
    ).toMatchObject({ tracesSampleRate: 0 });
  });

  test("rejects an invalid trace sample rate", () => {
    expect(() =>
      getSentryConfig({
        WBD_SENTRY_DSN: "https://public@example.com/2",
        WBD_SENTRY_TRACES_SAMPLE_RATE: "2",
      }),
    ).toThrow("WBD_SENTRY_TRACES_SAMPLE_RATE must be a number from 0 to 1");
  });
});

test("Sentry isolates authenticated users and skips expected request errors", async () => {
  const events = new Map<string, Sentry.Event["user"]>();
  Sentry.init({
    dsn: "https://public@example.com/1",
    defaultIntegrations: false,
    dataCollection: { userInfo: false, httpBodies: [] },
    integrations: [Sentry.fastifyIntegration()],
    transport: () => ({
      send: async ([, items]) => {
        for (const [header, payload] of items) {
          if (
            header.type === "event" &&
            typeof payload === "object" &&
            "exception" in payload
          ) {
            const event = payload as Sentry.Event;
            events.set(event.exception?.values?.[0]?.value ?? "", event.user);
          }
        }
        return { statusCode: 200 };
      },
      flush: async () => true,
    }),
  });
  const server = fastify();
  setupSentryErrorHandler(server);

  const mainDB = new DB(new BptreeInmemDriver());
  execSync(mainDB.loadTables([usersTable, tokensTable]));
  const first = syncDispatch(
    mainDB,
    register({ email: "one@example.com", hashedPassword: "hashed" }),
  );
  const second = syncDispatch(
    mainDB,
    register({ email: "two@example.com", hashedPassword: "hashed" }),
  );
  const firstAuthenticated = Promise.withResolvers<void>();
  const secondAuthenticated = Promise.withResolvers<void>();

  server.get<{ Params: { label: string } }>(
    "/failure/:label",
    async (request) => {
      await authenticateRequest(request, request.headers.authorization, mainDB);
      if (request.params.label === "first") {
        firstAuthenticated.resolve();
        await secondAuthenticated.promise;
      }
      if (request.params.label === "second") secondAuthenticated.resolve();
      throw new Error(request.params.label);
    },
  );
  server.register(
    async (sync) => {
      sync.setErrorHandler((_error, _request, reply) => reply.code(404).send());
      sync.get("/missing", async () => {
        throw new ResourceNotFoundError("Space");
      });
    },
    { prefix: "/api/sync/v4" },
  );

  try {
    const firstResponse = server.inject({
      url: "/failure/first",
      headers: { authorization: `Bearer ${first.token}` },
    });
    await firstAuthenticated.promise;
    const secondResponse = server.inject({
      url: "/failure/second",
      headers: { authorization: `Bearer ${second.token}` },
    });
    expect(
      (await Promise.all([firstResponse, secondResponse])).map(
        ({ statusCode }) => statusCode,
      ),
    ).toEqual([500, 500]);
    expect((await server.inject("/failure/anonymous")).statusCode).toBe(500);
    expect((await server.inject("/api/sync/v4/missing")).statusCode).toBe(404);
    await Sentry.flush();
    expect(events.get("first")).toEqual({ id: first.userId });
    expect(events.get("second")).toEqual({ id: second.userId });
    expect(events.has("anonymous")).toBe(true);
    expect(events.get("anonymous")?.id).toBeUndefined();
    expect(events.has("Space not found")).toBe(false);
  } finally {
    await server.close();
    await Sentry.close();
  }
});
