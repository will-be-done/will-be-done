import { createHash } from "node:crypto";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  createAction,
  createSelector,
  DB,
  execSync,
  selectAsync,
  selectFrom,
  syncDispatch,
  upsert,
  v,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import {
  formatHlc,
  SYNC_V4_MAX_FUTURE_SKEW_MS,
  SYNC_V4_SESSION_TTL_MS,
} from "@will-be-done/slices/common";
import { memberProfiles, projectsTable } from "@will-be-done/slices/space";
import { createAppRouter } from "../appRouter";
import { spaceDBConfig, userDBConfig } from "../db/configs";
import * as databases from "../db/db";
import { TursodHttpError } from "../db/tursod";
import { createServer } from "../server";
import { register, tokensTable, usersTable } from "../slices/authSlice";
import { dbsTable } from "../slices/dbSlice";
import { sharingTables, spaceMembersTable } from "../sharing/tables";
import { syncUploadSessionsTable } from "./tables";

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const testAction = createAction();
const overwriteSessionMaxObservedClock = testAction({
  name: "overwriteSessionMaxObservedClock",
  args: { uploadId: v.string(), clock: v.string() },
  handler: function* ({ uploadId, clock }) {
    const session = yield* selectFrom(syncUploadSessionsTable, "byId")
      .where((q) => q.eq("id", uploadId))
      .first();
    if (!session) throw new Error("Missing upload session");
    yield* upsert(syncUploadSessionsTable, [
      { ...session, maxObservedClock: clock },
    ]);
  },
});

const projectIds = createSelector()({
  name: "testProjectIds",
  args: {},
  handler: function* () {
    return (yield* selectFrom(projectsTable, "byIds")).map((row) => row.id);
  },
});

const setMember = testAction({
  name: "setMember",
  args: {
    spaceId: v.string(),
    userId: v.string(),
    role: v.union(v.literal("editor"), v.literal("viewer")),
  },
  handler: function* ({ spaceId, userId, role }) {
    yield* upsert(spaceMembersTable, [
      { id: `${spaceId}:${userId}`, spaceId, userId, role, createdAt: 0 },
    ]);
  },
});

describe("sync v4 routes", () => {
  afterEach(() => {
    mock.restore();
  });

  test("checksums the exact frozen upload payload before parsing it", async () => {
    const mainDB = new DB(new BptreeInmemDriver());
    execSync(
      mainDB.loadTables([usersTable, tokensTable, dbsTable, ...sharingTables]),
    );
    const auth = syncDispatch(
      mainDB,
      register({ email: "user@example.com", hashedPassword: "hash" }),
    );
    const config = userDBConfig(auth.userId);
    const driver = new BptreeInmemDriver();
    const userDB = new DB(driver);
    execSync(userDB.loadTables(config.persistDBTables));

    spyOn(databases, "getHyperDB").mockResolvedValue({
      db: userDB,
      dbConfig: config,
      nextClock: Object.assign(() => "", { observe: () => {} }),
      clientId: "server",
    } as never);

    const server = createServer({
      appRouter: createAppRouter({ mainDB, captchaConfig: null }),
      logger: false,
      serveFrontend: false,
      mainDB,
    });

    try {
      const oversizedSessionResponse = await server.inject({
        method: "POST",
        url: `/api/sync/v4/user/${auth.userId}/sessions`,
        headers: { authorization: `Bearer ${auth.token}` },
        payload: {
          syncVersion: 13,
          dbId: auth.userId,
          dbType: "user",
          clientId: "client",
          expectedAcceptedClientCursor: null,
          coveredClientCursor: null,
          expectedAcknowledgedServerRevision: 0,
          appliedServerRevision: 0,
          padding: "x".repeat(70 * 1024),
        },
      });
      expect(oversizedSessionResponse.statusCode).toBe(413);

      const beginTx = spyOn(driver, "beginTx").mockImplementationOnce(() => {
        // HyperDB's SQLite driver wraps scan failures.
        throw new Error("Scan failed for index byId", {
          cause: new TursodHttpError(
            500,
            "BUSY_SNAPSHOT",
            "statement row loading failed",
            "autocommit",
          ),
        });
      });
      const sessionResponse = await server.inject({
        method: "POST",
        url: `/api/sync/v4/user/${auth.userId}/sessions`,
        headers: { authorization: `Bearer ${auth.token}` },
        payload: {
          syncVersion: 13,
          dbId: auth.userId,
          dbType: "user",
          clientId: "client",
          expectedAcceptedClientCursor: null,
          coveredClientCursor: null,
          expectedAcknowledgedServerRevision: 0,
          appliedServerRevision: 0,
        },
      });
      expect(sessionResponse.statusCode).toBe(200);
      expect(beginTx.mock.calls).toHaveLength(2);
      const session = sessionResponse.json() as {
        uploadId: string;
        serverTimeMs: number;
        limits: { maxFutureSkewMs: number };
      };
      const { uploadId } = session;
      expect(session.serverTimeMs).toBeGreaterThan(0);
      expect(session.limits.maxFutureSkewMs).toBe(SYNC_V4_MAX_FUTURE_SKEW_MS);
      const clock = formatHlc({
        physical: 1_700_000_000_000,
        logical: 0,
        actorId: "client",
      });
      const row = {
        id: "space-1",
        type: "space",
        name: "Space",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      const change = {
        id: "spaces:space-1",
        entityId: "space-1",
        tableName: "spaces",
        createdAt: clock,
        updatedAt: clock,
        deletedAt: null,
        clientId: "client",
        changes: Object.fromEntries(
          Object.keys(row).map((key) => [key, clock]),
        ),
      };
      const payload = JSON.stringify([
        { tableName: "spaces", data: [{ change, row }] },
      ]);

      const chunkResponse = await server.inject({
        method: "PUT",
        url: `/api/sync/v4/user/${auth.userId}/sessions/${uploadId}/chunks/0`,
        headers: { authorization: `Bearer ${auth.token}` },
        payload: { checksum: sha256(payload), payload },
      });

      expect(chunkResponse.statusCode).toBe(200);
      expect(
        chunkResponse.json() as { changeCount: number; replay: boolean },
      ).toEqual({ changeCount: 1, replay: false });

      const retryResponse = await server.inject({
        method: "PUT",
        url: `/api/sync/v4/user/${auth.userId}/sessions/${uploadId}/chunks/0`,
        headers: { authorization: `Bearer ${auth.token}` },
        payload: { checksum: sha256(payload), payload },
      });
      expect(retryResponse.statusCode).toBe(200);
      expect(
        retryResponse.json() as { changeCount: number; replay: boolean },
      ).toEqual({ changeCount: 1, replay: true });

      const futureClock = formatHlc({
        physical: Date.now() + 2 * 60 * 60 * 1000,
        logical: 0,
        actorId: "future-client",
      });
      const futurePayload = JSON.stringify([
        {
          tableName: "spaces",
          data: [
            {
              row,
              change: {
                ...change,
                createdAt: futureClock,
                updatedAt: futureClock,
                clientId: "future-client",
                changes: Object.fromEntries(
                  Object.keys(row).map((key) => [key, futureClock]),
                ),
              },
            },
          ],
        },
      ]);
      const futureResponse = await server.inject({
        method: "PUT",
        url: `/api/sync/v4/user/${auth.userId}/sessions/${uploadId}/chunks/1`,
        headers: { authorization: `Bearer ${auth.token}` },
        payload: {
          checksum: sha256(futurePayload),
          payload: futurePayload,
        },
      });
      expect(futureResponse.statusCode).toBe(422);
      expect(futureResponse.json()).toMatchObject({
        code: "SYNC_CLOCK_SKEW",
        observedClock: futureClock,
        maxFutureSkewMs: SYNC_V4_MAX_FUTURE_SKEW_MS,
      });

      const behindClock = formatHlc({
        physical: Date.now() - 2 * 60 * 60 * 1000,
        logical: 0,
        actorId: "behind-client",
      });
      const behindPayload = JSON.stringify([
        {
          tableName: "spaces",
          data: [
            {
              row,
              change: {
                ...change,
                createdAt: behindClock,
                updatedAt: behindClock,
                clientId: "behind-client",
                changes: Object.fromEntries(
                  Object.keys(row).map((key) => [key, behindClock]),
                ),
              },
            },
          ],
        },
      ]);
      const behindResponse = await server.inject({
        method: "PUT",
        url: `/api/sync/v4/user/${auth.userId}/sessions/${uploadId}/chunks/1`,
        headers: { authorization: `Bearer ${auth.token}` },
        payload: {
          checksum: sha256(behindPayload),
          payload: behindPayload,
        },
      });
      expect(behindResponse.statusCode).toBe(200);

      // Simulate a future-clock chunk staged before skew validation was
      // deployed. Commit must validate before observing the session clock.
      syncDispatch(
        userDB,
        overwriteSessionMaxObservedClock({ uploadId, clock: futureClock }),
      );
      const commitResponse = await server.inject({
        method: "POST",
        url: `/api/sync/v4/user/${auth.userId}/sessions/${uploadId}/commit`,
        headers: { authorization: `Bearer ${auth.token}` },
        payload: {
          chunkCount: 2,
          changeCount: 2,
          throughCursor: {
            clock: behindClock,
            changeId: change.id,
          },
          checksum: sha256([sha256(payload), sha256(behindPayload)].join("\n")),
        },
      });
      expect(commitResponse.statusCode).toBe(422);
      expect(commitResponse.json()).toMatchObject({
        code: "SYNC_CLOCK_SKEW",
        observedClock: futureClock,
      });

      const now = Date.now();
      spyOn(Date, "now").mockReturnValue(now + SYNC_V4_SESSION_TTL_MS + 1);
      const expiredResponse = await server.inject({
        method: "PUT",
        url: `/api/sync/v4/user/${auth.userId}/sessions/${uploadId}/chunks/1`,
        headers: { authorization: `Bearer ${auth.token}` },
        payload: { checksum: sha256(payload), payload },
      });
      expect(expiredResponse.statusCode).toBe(404);
      expect(expiredResponse.json() as { error: string }).toEqual({
        error: "Sync upload session is not active",
      });
    } finally {
      await server.close();
    }
  });

  test("a member demoted to viewer can't get staged changes applied", async () => {
    const mainDB = new DB(new BptreeInmemDriver());
    execSync(
      mainDB.loadTables([usersTable, tokensTable, dbsTable, ...sharingTables]),
    );
    const auth = syncDispatch(
      mainDB,
      register({ email: "member@example.com", hashedPassword: "hash" }),
    );
    const spaceId = "space-1";
    const setRole = (role: "editor" | "viewer") =>
      syncDispatch(mainDB, setMember({ spaceId, userId: auth.userId, role }));
    setRole("editor");
    const config = spaceDBConfig(spaceId);
    const spaceDB = new DB(new BptreeInmemDriver());
    execSync(spaceDB.loadTables(config.persistDBTables));
    spyOn(databases, "getHyperDB").mockResolvedValue({
      db: spaceDB,
      dbConfig: config,
      nextClock: Object.assign(() => "", { observe: () => {} }),
      clientId: "server",
    } as never);

    const server = createServer({
      appRouter: createAppRouter({ mainDB, captchaConfig: null }),
      logger: false,
      serveFrontend: false,
      mainDB,
    });
    const request = (
      method: "POST" | "PUT",
      path: string,
      payload: Record<string, unknown>,
    ) =>
      server.inject({
        method,
        url: `/api/sync/v4/space/${spaceId}${path}`,
        headers: { authorization: `Bearer ${auth.token}` },
        payload,
      });
    const openSession = async () => {
      const response = await request("POST", "/sessions", {
        syncVersion: 13,
        dbId: spaceId,
        dbType: "space",
        clientId: "client",
        expectedAcceptedClientCursor: null,
        coveredClientCursor: null,
        expectedAcknowledgedServerRevision: 0,
        appliedServerRevision: 0,
      });
      expect(response.statusCode).toBe(200);
      return (response.json() as { uploadId: string }).uploadId;
    };
    const clock = formatHlc({
      physical: Date.now(),
      logical: 0,
      actorId: "client",
    });
    const chunk = (id: string) => {
      const row = {
        type: "project",
        id,
        title: "Project",
        icon: "",
        isInbox: false,
        orderToken: "a0",
        createdAt: 0,
      };
      const payload = JSON.stringify([
        {
          tableName: "projects",
          data: [
            {
              row,
              change: {
                id: `projects:${id}`,
                entityId: id,
                tableName: "projects",
                createdAt: clock,
                updatedAt: clock,
                deletedAt: null,
                clientId: "client",
                changes: Object.fromEntries(
                  Object.keys(row).map((key) => [key, clock]),
                ),
              },
            },
          ],
        },
      ]);
      return { checksum: sha256(payload), payload };
    };
    try {
      const uploadId = await openSession();
      // Syncing records who the member is, so clients can name creators.
      expect(
        await selectAsync(spaceDB, { selector: memberProfiles, args: {} }),
      ).toMatchObject([{ id: auth.userId, email: "member@example.com" }]);
      const staged = chunk("staged");
      expect(
        (await request("PUT", `/sessions/${uploadId}/chunks/0`, staged))
          .statusCode,
      ).toBe(200);

      setRole("viewer");
      const refused = await request(
        "PUT",
        `/sessions/${uploadId}/chunks/1`,
        chunk("refused"),
      );
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toMatchObject({ code: "SPACE_READ_ONLY" });

      const commit = (
        chunkCount: number,
        changeCount: number,
        checksum: string,
      ) =>
        request("POST", `/sessions/${uploadId}/commit`, {
          chunkCount,
          changeCount,
          throughCursor: null,
          checksum,
        });
      const full = await commit(1, 1, sha256(staged.checksum));
      expect(full.statusCode).toBe(403);
      expect(full.json()).toMatchObject({ code: "SPACE_READ_ONLY" });
      // Claiming an empty upload doesn't slip the staged chunk through.
      expect((await commit(0, 0, sha256(""))).statusCode).toBe(409);
      expect(
        await selectAsync(spaceDB, { selector: projectIds, args: {} }),
      ).toEqual([]);

      // An empty upload still syncs, so the viewer keeps downloading.
      const emptyUploadId = await openSession();
      const empty = await request("POST", `/sessions/${emptyUploadId}/commit`, {
        chunkCount: 0,
        changeCount: 0,
        throughCursor: null,
        checksum: sha256(""),
      });
      expect(empty.statusCode).toBe(200);
    } finally {
      await server.close();
    }
  });
});
