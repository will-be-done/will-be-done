import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  asyncDispatch,
  createAction,
  DB,
  defineTable,
  execAsync,
  execSync,
  PreloadedHybridDB,
  SubscribableDB,
  upsert,
  v,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { type Context, Effect, Exit, Layer, Scope } from "effect";
import { BrowserDigestLive } from "@/services/browserDigest";
import {
  makeTestLogger,
  makeTestPage,
  makeTestServerChanges,
  makeTestTabs,
  requestText,
  testAuthSession,
  testHttpClient,
} from "@/services/testing";
import {
  changesTable,
  createHlcClock,
  syncStateTable,
  syncStateId,
  type ChangesetArrayType,
  type ClientCursor,
  type SyncSessionResponse,
} from "@will-be-done/slices/common";
import { createSpace, spacesTable } from "@will-be-done/slices/user";
import { Database } from "./database";
import { Syncer, type SyncerServices } from "./syncer";
import { freezeSyncV4Upload, getPendingSyncV4Upload } from "./syncActions";
import {
  shouldRestartFrozenUpload,
  SyncHttpError,
  SyncNetworkError,
} from "./syncErrors";
import type { SyncConfig } from "./syncTypes";
import { clientSyncV4Tables } from "./syncV4Tables";
import type { SyncStatus } from "./syncStatus";
import { makeCrossTabChanges } from "./crossTabChanges";
import { makeLocalPersistQueue } from "./localPersistQueue";
import { registerSyncChangeHooks } from "./syncChangeHooks";
import { waitForPromise } from "./hyperdbTesting";

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

const unexpectedRequest: Fetch = async (input) => {
  throw new Error(`Unexpected sync request: ${input}`);
};

const makeEnv = () => ({
  tabs: makeTestTabs(),
  page: makeTestPage(),
  serverChanges: makeTestServerChanges(),
  logger: makeTestLogger(),
  fetch: unexpectedRequest,
});
let env = makeEnv();
const scopes: Scope.Closeable[] = [];

const stubFetch = (fetch: Fetch) => {
  env.fetch = fetch;
};

const testServices = () =>
  Layer.mergeAll(
    env.tabs.layer,
    env.page.layer,
    env.serverChanges.layer,
    env.logger.layer,
    testAuthSession(),
    testHttpClient(() => env.fetch),
    BrowserDigestLive,
  );

// Builds a component on `db` with the test services, kept alive until the
// test ends.
const inScope = <A>(
  db: SubscribableDB,
  effect: Effect.Effect<A, never, SyncerServices | Scope.Scope>,
) => {
  const scope = Scope.makeUnsafe();
  scopes.push(scope);
  return Effect.runSync(
    effect.pipe(
      Scope.provide(scope),
      Effect.provide(Layer.mergeAll(testServices(), Database.layer(db))),
    ),
  );
};

const runSyncV4 = (syncer: Syncer) =>
  Effect.runPromise(
    (syncer as unknown as SyncerTestAccess)
      .syncV4()
      .pipe(
        Effect.provide(
          (syncer as unknown as { services: Context.Context<SyncerServices> })
            .services,
        ),
      ),
  );

type SyncerTestAccess = {
  syncV4: () => Effect.Effect<boolean, unknown, SyncerServices>;
};

const config: SyncConfig = {
  dbId: "db-1",
  dbType: "user",
  persistDBTables: [],
  syncableDBTables: [],
  tableNameMap: {},
  afterInit: Effect.void,
};

const createSyncer = (syncConfig = config, initialSync = false) => {
  const db = new SubscribableDB(new DB(new BptreeInmemDriver()));
  execSync(
    db.loadTables([
      ...syncConfig.syncableDBTables,
      changesTable,
      syncStateTable,
      ...clientSyncV4Tables,
    ]),
  );
  const nextClock = createHlcClock("client-1");
  return {
    db,
    syncer: inScope(
      db,
      Syncer.make("client-1", syncConfig, nextClock, { initialSync }),
    ),
  };
};

const sessionResponse = (uploadId: string): SyncSessionResponse => ({
  uploadId,
  uploadFromCursor: null,
  downloadFromRevision: 0,
  serverAcknowledgedRevision: 0,
  serverHistoryLost: false,
  serverAhead: false,
  expiresAt: Date.now() + 60_000,
  serverTimeMs: Date.now(),
  limits: {
    maxChunkChanges: 256,
    maxChunkBytes: 1024 * 1024,
    maxFutureSkewMs: 5 * 60 * 1000,
  },
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const deferred = <T = void>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

const statusReached = (syncer: Syncer, phase: SyncStatus["phase"]) =>
  Effect.runPromise(syncer.status.waitFor((status) => status.phase === phase));

const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });

beforeEach(() => {
  env = makeEnv();
});

const stop = async (syncer: Syncer, run: Promise<void>) => {
  await syncer.stop();
  await run;
};

describe("sync status", () => {
  const stubSuccessfulSync = (
    beforeCommit?: (init?: RequestInit) => Promise<void>,
  ) => {
    stubFetch(
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).endsWith("/sessions")) {
          return jsonResponse(sessionResponse("upload-1"));
        }
        await beforeCommit?.(init);
        return jsonResponse({
          acceptedClientCursor: null,
          serverRevision: 0,
          download: { type: "inline", changesets: [] },
        });
      }),
    );
  };

  it("reports real session stages and marks success only after apply", async () => {
    vi.useFakeTimers();
    const { syncer } = createSyncer();
    const commit = deferred();
    const statuses: SyncStatus[] = [];
    syncer.status.subscribe((status) => statuses.push(status));
    stubSuccessfulSync(() => commit.promise);

    const run = syncer.run();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(syncer.status.get()).toMatchObject({
      phase: "committing",
      lastSyncedAt: null,
    });

    commit.resolve();
    await vi.waitFor(() => expect(syncer.status.get().phase).toBe("synced"));
    expect(statuses.map((status) => status.phase)).toEqual([
      "connecting",
      "preparing",
      "uploading",
      "committing",
      "downloading",
      "applying",
      "synced",
    ]);
    expect(syncer.status.get().lastSyncedAt).toBeTypeOf("number");
    await stop(syncer, run);
  });

  it("keeps the last successful time through a connection failure and recovers", async () => {
    vi.useFakeTimers();
    const { syncer } = createSyncer();
    stubSuccessfulSync();
    const run = syncer.run();
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() => expect(syncer.status.get().phase).toBe("synced"));
    const lastSyncedAt = syncer.status.get().lastSyncedAt;

    stubFetch(vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    syncer.forceSync();
    await vi.waitFor(() => expect(syncer.status.get().phase).toBe("error"));
    expect(syncer.status.get()).toMatchObject({
      lastSyncedAt,
      error: "Could not reach the server. Sync will retry automatically.",
    });

    stubSuccessfulSync();
    syncer.forceSync();
    await vi.waitFor(() => expect(syncer.status.get().phase).toBe("synced"));
    expect(syncer.status.get().error).toBeNull();
    await stop(syncer, run);
  });

  it("runs a never-synced database's first session at once and ends initial sync when it finishes", async () => {
    vi.useFakeTimers();
    const { syncer } = createSyncer(config, true);
    stubSuccessfulSync();
    expect(syncer.initialSync.get()).toBe(true);

    const run = syncer.run();
    await Effect.runPromise(syncer.initialSync.waitFor((pending) => !pending));
    expect(syncer.status.get().phase).toBe("synced");
    await stop(syncer, run);
  });

  it("ends initial sync when the first session fails", async () => {
    vi.useFakeTimers();
    const { syncer } = createSyncer(config, true);
    stubFetch(vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    const run = syncer.run();
    await Effect.runPromise(syncer.initialSync.waitFor((pending) => !pending));
    expect(syncer.status.get().phase).toBe("error");
    await stop(syncer, run);
  });

  it("syncNow ignores a session that was already running", async () => {
    vi.useFakeTimers();
    const { syncer } = createSyncer();
    const firstCommit = deferred();
    const secondCommit = deferred();
    let commitCalls = 0;
    stubSuccessfulSync(async () => {
      commitCalls += 1;
      if (commitCalls > 1) return secondCommit.promise;
      await firstCommit.promise;
      throw new TypeError("Failed to fetch");
    });
    const run = syncer.run();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(syncer.status.get().phase).toBe("committing");

    let settled = false;
    const done = syncer.syncNow().then(() => {
      settled = true;
    });
    firstCommit.resolve();
    await vi.waitFor(() => expect(commitCalls).toBe(2));
    expect(settled).toBe(false);

    secondCommit.resolve();
    await done;
    expect(syncer.status.get().phase).toBe("synced");
    await stop(syncer, run);
  });

  it("syncNow rejects when its session fails", async () => {
    vi.useFakeTimers();
    const { syncer } = createSyncer();
    stubSuccessfulSync();
    const run = syncer.run();
    await vi.advanceTimersByTimeAsync(2_000);
    await statusReached(syncer, "synced");

    stubFetch(vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(syncer.syncNow()).rejects.toThrow(
      "Could not reach the server",
    );
    await stop(syncer, run);
  });

  it("retries a space the server did not know yet once the user database syncs", async () => {
    vi.useFakeTimers();
    let spaceOnServer = false;
    stubFetch(
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("/space/") && !spaceOnServer) {
          return jsonResponse({ error: "Space not found" }, 404);
        }
        if (url.endsWith("/sessions")) {
          return jsonResponse(sessionResponse("upload-1"));
        }
        if (url.includes("/user/")) spaceOnServer = true;
        return jsonResponse({
          acceptedClientCursor: null,
          serverRevision: 0,
          download: { type: "inline", changesets: [] },
        });
      }),
    );
    const { syncer: spaceSyncer } = createSyncer({
      ...config,
      dbId: "space-1",
      dbType: "space",
    });
    const spaceRun = spaceSyncer.run();
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() =>
      expect(spaceSyncer.status.get().phase).toBe("error"),
    );

    const { syncer: userSyncer } = createSyncer();
    const userRun = userSyncer.run();
    await vi.advanceTimersByTimeAsync(2_000);

    await vi.waitFor(() =>
      expect(spaceSyncer.status.get().phase).toBe("synced"),
    );
    await stop(userSyncer, userRun);
    await stop(spaceSyncer, spaceRun);
  });

  it("tracks staged download batches and waits for acknowledgement before success", async () => {
    vi.useFakeTimers();
    const { syncer } = createSyncer();
    const firstChunk = deferred();
    const secondChunk = deferred();
    const acknowledgement = deferred();
    const sha256 = async (value: string) => {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(value),
      );
      return [...new Uint8Array(digest)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
    };
    const checksum = await sha256("[]");
    const manifest = await sha256(`${checksum}\n${checksum}`);
    stubFetch(
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/sessions"))
          return jsonResponse(sessionResponse("upload-1"));
        if (url.endsWith("/commit"))
          return jsonResponse({
            acceptedClientCursor: null,
            serverRevision: 0,
            download: {
              type: "staged",
              downloadId: "download-1",
              chunkCount: 2,
              checksum: manifest,
            },
          });
        if (url.endsWith("/ack")) {
          await acknowledgement.promise;
          return jsonResponse({});
        }
        await (url.endsWith("/0") ? firstChunk.promise : secondChunk.promise);
        return jsonResponse({ checksum, changesets: [] });
      }),
    );
    const run = syncer.run();
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() =>
      expect(syncer.status.get()).toMatchObject({
        phase: "downloading",
        progress: { completed: 0, total: 2 },
      }),
    );
    firstChunk.resolve();
    await vi.waitFor(() =>
      expect(syncer.status.get().progress).toEqual({ completed: 1, total: 2 }),
    );
    secondChunk.resolve();
    await vi.waitFor(() => expect(syncer.status.get().phase).toBe("applying"));
    expect(syncer.status.get().lastSyncedAt).toBeNull();
    acknowledgement.resolve();
    await vi.waitFor(() => expect(syncer.status.get().phase).toBe("synced"));
    await stop(syncer, run);
  });

  it("aborts the in-flight session and keeps update-required status", async () => {
    vi.useFakeTimers();
    const { syncer } = createSyncer();
    const commit = deferred();
    const commitStarted = deferred<AbortSignal>();
    stubSuccessfulSync((init) => {
      commitStarted.resolve(init!.signal!);
      return commit.promise;
    });
    const run = syncer.run();
    await vi.advanceTimersByTimeAsync(2_000);
    const commitSignal = await commitStarted.promise;
    env.serverChanges.emit({ _tag: "UpdateRequired" });
    expect(syncer.status.get().phase).toBe("update-required");
    await aborted(commitSignal);
    commit.resolve();
    await run;
    expect(syncer.status.get()).toMatchObject({
      phase: "update-required",
      lastSyncedAt: null,
    });
  });

  it("stops the previous loop before a leader handoff starts the next one", async () => {
    vi.useFakeTimers();
    const { syncer } = createSyncer();
    const events: string[] = [];
    const firstCommit = deferred();
    stubFetch(
      vi.fn(async (input: string | URL | Request, init: RequestInit) => {
        if (String(input).endsWith("/sessions")) {
          events.push("session");
          return jsonResponse(sessionResponse("upload-1"));
        }
        events.push("commit");
        if (events.length === 2) {
          init.signal?.addEventListener("abort", () =>
            events.push("first commit aborted"),
          );
          firstCommit.resolve();
          return new Promise<Response>(() => {});
        }
        return jsonResponse({
          acceptedClientCursor: null,
          serverRevision: 0,
          download: { type: "inline", changesets: [] },
        });
      }),
    );

    const first = syncer.run();
    await vi.advanceTimersByTimeAsync(2_000);
    await firstCommit.promise;
    const second = syncer.run();
    await first;
    const synced = statusReached(syncer, "synced");
    await vi.advanceTimersByTimeAsync(2_000);
    await synced;
    // The frozen upload is resumed rather than started again.
    expect(events).toEqual([
      "session",
      "commit",
      "first commit aborted",
      "commit",
    ]);
    await stop(syncer, second);
  });

  it.each([
    [
      "two handoffs arrive back to back",
      (syncer: Syncer) => {
        void syncer.run();
        return syncer.run();
      },
    ],
    [
      "a loop starts while stop() is still waiting",
      (syncer: Syncer) => {
        void syncer.stop();
        return syncer.run();
      },
    ],
  ])(
    "waits for a local transaction to finish when %s",
    async (_case, restart) => {
      vi.useFakeTimers();
      const { syncer } = createSyncer();
      const access = syncer as unknown as SyncerTestAccess;
      const transaction = deferred();
      const nextSession = deferred();
      let sessions = 0;
      vi.spyOn(access, "syncV4").mockImplementation(() => {
        sessions += 1;
        if (sessions === 1) {
          return Effect.promise(() => transaction.promise).pipe(
            Effect.as(true),
            Effect.uninterruptible,
          );
        }
        nextSession.resolve();
        return Effect.never;
      });

      const first = syncer.run();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(sessions).toBe(1);
      const last = restart(syncer);
      await vi.advanceTimersByTimeAsync(2_000);
      // The new loop must not start while the first one is still committing.
      expect(sessions).toBe(1);

      transaction.resolve();
      await first;
      await vi.advanceTimersByTimeAsync(2_000);
      await nextSession.promise;
      expect(sessions).toBe(2);
      await stop(syncer, last);
    },
  );

  it.each([
    [
      "before the response headers arrive",
      () => new Promise<Response>(() => {}),
    ],
    [
      "while the response body is still downloading",
      async () =>
        new Response(new ReadableStream({ pull: () => new Promise(() => {}) })),
    ],
  ])(
    "times out and aborts a request that stalls %s, then reports a retryable error",
    async (_stage, respond) => {
      vi.useFakeTimers();
      const { syncer } = createSyncer();
      let signal: AbortSignal | null | undefined;
      stubFetch(
        vi.fn((_input: string | URL | Request, init: RequestInit) => {
          signal = init.signal;
          return respond();
        }),
      );
      const run = syncer.run();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(syncer.status.get().phase).toBe("connecting");
      const failed = statusReached(syncer, "error");
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect((await failed).error).toBe(
        "Sync could not finish. It will retry automatically.",
      );
      expect(signal?.aborted).toBe(true);
      await stop(syncer, run);
    },
  );

  it("does not report a deferred or discarded transfer as a successful sync", async () => {
    vi.useFakeTimers();
    const { syncer } = createSyncer();
    vi.spyOn(syncer as unknown as SyncerTestAccess, "syncV4").mockReturnValue(
      Effect.succeed(false),
    );
    const run = syncer.run();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(syncer.status.get()).toMatchObject({
      phase: "waiting",
      lastSyncedAt: null,
    });
    await stop(syncer, run);
  });

  it("shares the leader's status with a new tab and wakes the leader for follower writes", async () => {
    vi.useFakeTimers();
    const { syncer: leader } = createSyncer();
    stubSuccessfulSync();
    const run = leader.run();
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() => expect(leader.status.get().phase).toBe("synced"));

    env.tabs.nextIsLeader = false;
    const { syncer: follower } = createSyncer();
    expect(follower.status.get()).toEqual(leader.status.get());
    const commit = deferred();
    stubSuccessfulSync(() => commit.promise);
    follower.forceSync();
    expect(leader.status.get().phase).toBe("waiting");
    await vi.waitFor(() =>
      expect(follower.status.get().phase).toBe("committing"),
    );
    commit.resolve();
    await vi.waitFor(() => expect(follower.status.get().phase).toBe("synced"));
    expect(follower.status.get()).toEqual(leader.status.get());
    await stop(leader, run);
  });

  it("uploads a follower write after delayed change delivery without waiting for a poll", async () => {
    vi.useFakeTimers();
    const items = defineTable("delayed_follower_items", {
      id: v.string(),
      title: v.string(),
    });
    const tables = [items, changesTable, syncStateTable, ...clientSyncV4Tables];
    const driver = new BptreeInmemDriver();
    const primary = new DB(driver);
    const followerDB = new SubscribableDB(new DB(driver));
    await execAsync(primary.loadTables(tables));
    await execAsync(followerDB.loadTables(tables));
    const leaderDB = new SubscribableDB(new PreloadedHybridDB(primary));
    await execAsync(leaderDB.loadTables(tables));
    const syncConfig = {
      ...config,
      persistDBTables: tables,
      syncableDBTables: [items],
      tableNameMap: { [items.tableName]: items },
    };
    const leaderClock = createHlcClock("client-1/leader");
    const leader = inScope(
      leaderDB,
      Syncer.make("client-1", syncConfig, leaderClock),
    );
    registerSyncChangeHooks({
      syncSubDb: leaderDB,
      syncableDBTables: [items],
      clientId: "client-1",
      nextClock: leaderClock,
    });
    inScope(
      leaderDB,
      makeCrossTabChanges({
        ready: Effect.void,
        clientId: "client-1",
        syncConfig,
        nextClock: leaderClock,
        onApplied: () => leader.forceSync(),
      }),
    );

    let sessions = 0;
    let acceptedCursor: ClientCursor | null = null;
    const uploaded: ChangesetArrayType = [];
    const committed: ChangesetArrayType = [];
    const commitGate = deferred();
    stubFetch(
      vi.fn(async (input: string | URL | Request, init: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/sessions")) {
          sessions += 1;
          return jsonResponse({
            ...sessionResponse(`upload-${sessions}`),
            uploadFromCursor: acceptedCursor,
          });
        }
        if (url.includes("/chunks/")) {
          const { payload } = JSON.parse(await requestText(init));
          uploaded.push(...(JSON.parse(payload) as ChangesetArrayType));
          return jsonResponse({});
        }
        if (url.endsWith("/commit")) {
          const { changeCount, throughCursor } = JSON.parse(
            await requestText(init),
          );
          if (changeCount > 0) {
            await commitGate.promise;
            committed.push(...uploaded);
          }
          acceptedCursor = throughCursor;
          return jsonResponse({
            acceptedClientCursor: acceptedCursor,
            serverRevision: 0,
            download: { type: "inline", changesets: [] },
          });
        }
        throw new Error(`Unexpected sync request: ${url}`);
      }),
    );

    const run = leader.run();
    try {
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.waitFor(() => expect(leader.status.get().phase).toBe("synced"));
      env.tabs.nextIsLeader = false;
      const followerClock = createHlcClock("client-1/follower");
      const follower = inScope(
        followerDB,
        Syncer.make("client-1", syncConfig, followerClock),
      );
      registerSyncChangeHooks({
        syncSubDb: followerDB,
        syncableDBTables: [items],
        clientId: "client-1",
        nextClock: followerClock,
      });
      const followerChanges = inScope(
        followerDB,
        makeCrossTabChanges({
          ready: Effect.void,
          clientId: "client-1",
          syncConfig,
          nextClock: followerClock,
          onApplied: () => follower.forceSync(),
        }),
      );
      inScope(
        followerDB,
        makeLocalPersistQueue({
          postChanges: followerChanges.postChanges,
          onPersisted: () => follower.forceSync(),
        }),
      );

      env.tabs.holdChanges = true;
      const row = { id: "follower-write", title: "Must reach the server" };
      await asyncDispatch(
        followerDB,
        createAction()({
          name: "writeFromFollower",
          args: {},
          handler: function* () {
            yield* upsert(items, [row]);
          },
        })({}),
      );
      await vi.waitFor(() => expect(sessions).toBe(2));
      await vi.waitFor(() => expect(leader.status.get().phase).toBe("synced"));
      expect(follower.status.get().phase).toBe("synced");
      expect(uploaded).toEqual([]);
      expect(env.tabs.held).toHaveLength(1);

      // The status-channel wake-up has already finished an empty session.
      // Only delivery and completion of the changes-channel merge can wake it now.
      env.tabs.holdChanges = false;
      env.tabs.releaseChanges();
      await vi.waitFor(() => expect(uploaded).toHaveLength(1));
      expect(uploaded[0].data).toEqual([expect.objectContaining({ row })]);
      expect(committed).toEqual([]);
      expect(leader.status.get().phase).not.toBe("synced");
      expect(follower.status.get().phase).not.toBe("synced");
      commitGate.resolve();
      await vi.waitFor(() =>
        expect(follower.status.get().phase).toBe("synced"),
      );
      expect(committed).toEqual(uploaded);
      expect(sessions).toBe(3);
    } finally {
      commitGate.resolve();
      await stop(leader, run);
    }
  });
});

afterEach(async () => {
  for (const scope of scopes.splice(0)) {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("sync v4 request recovery", () => {
  it("uploads a new space with valid checksums when Web Crypto is unavailable", async () => {
    vi.stubGlobal("crypto", {
      getRandomValues: crypto.getRandomValues.bind(crypto),
    });
    const userConfig = {
      ...config,
      syncableDBTables: [spacesTable],
      tableNameMap: { [spacesTable.tableName]: spacesTable },
    };
    const { db, syncer } = createSyncer(userConfig);
    registerSyncChangeHooks({
      syncSubDb: db,
      syncableDBTables: userConfig.syncableDBTables,
      clientId: "client-1",
      nextClock: createHlcClock("client-1"),
    });
    const space = await asyncDispatch(db, createSpace({ name: "Café" }));
    const upload =
      vi.fn<(body: { payload: string; checksum: string }) => void>();
    const commit = vi.fn();
    stubFetch(async (url, init) => {
      if (url.endsWith("/sessions")) {
        return jsonResponse(sessionResponse("upload-1"));
      }
      const body = JSON.parse(await requestText(init));
      if (url.endsWith("/chunks/0")) {
        upload(body);
        return jsonResponse({ changeCount: 1 });
      }
      if (url.endsWith("/commit")) {
        commit(body);
        return jsonResponse({
          acceptedClientCursor: body.throughCursor,
          serverRevision: 1,
          download: { type: "inline", changesets: [] },
        });
      }
      throw new Error(`Unexpected sync request: ${url}`);
    });

    await expect(runSyncV4(syncer)).resolves.toBe(true);
    expect(upload).toHaveBeenCalledTimes(1);
    const { payload, checksum } = upload.mock.calls[0][0];
    expect(JSON.parse(payload)[0].data[0].row).toEqual(space);
    expect(checksum).toBe(createHash("sha256").update(payload).digest("hex"));
    expect(commit).toHaveBeenCalledWith(
      expect.objectContaining({
        checksum: createHash("sha256").update(checksum).digest("hex"),
      }),
    );
  });

  it("keeps the HTTP status when the error body cannot be read", async () => {
    const { syncer } = createSyncer();
    stubFetch(
      async () =>
        new Response(
          new ReadableStream({
            start: (controller) =>
              controller.error(new Error("connection reset")),
          }),
          { status: 401 },
        ),
    );

    await expect(runSyncV4(syncer)).rejects.toMatchObject({
      _tag: "SyncHttpError",
      status: 401,
      body: "",
    });
  });

  it("waits for durable download apply before acknowledging the server", async () => {
    const { db, syncer } = createSyncer();
    const blocked = deferred();
    const durable = deferred();
    const acknowledged = deferred();
    vi.spyOn(db, "waitForPersistence").mockImplementation(function* () {
      const state = execSync(
        db.intervalScan(syncStateTable, "byId", [
          { eq: [{ col: "id", val: syncStateId }] },
        ]),
      )[0];
      if (state?.lastServerAppliedRevision === 7) {
        blocked.resolve();
        yield* waitForPromise(durable.promise);
      }
    });
    const ack = vi.fn();
    stubFetch(
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.endsWith("/sessions"))
          return jsonResponse(sessionResponse("durability-upload"));
        if (url.endsWith("/commit"))
          return jsonResponse({
            acceptedClientCursor: null,
            serverRevision: 7,
            download: {
              type: "staged",
              downloadId: "durability-download",
              chunkCount: 0,
              checksum:
                "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            },
          });
        if (url.endsWith("/ack")) {
          ack();
          acknowledged.resolve();
          return jsonResponse({});
        }
        throw new Error(`Unexpected sync request: ${url}`);
      }),
    );
    const running = runSyncV4(syncer);
    try {
      expect(
        await Promise.race([
          blocked.promise.then(() => "blocked"),
          acknowledged.promise.then(() => "acknowledged"),
          running.then(() => "finished"),
        ]),
      ).toBe("blocked");
      expect(ack).not.toHaveBeenCalled();
    } finally {
      durable.resolve();
      await running;
    }
    expect(ack).toHaveBeenCalledOnce();
  });

  it("wakes a fresh session when a resumed upload predates local changes", async () => {
    const items = defineTable("resumed_items", {
      id: v.string(),
      title: v.string(),
    });
    const syncConfig = {
      ...config,
      syncableDBTables: [items],
      tableNameMap: { [items.tableName]: items },
    };
    const { db, syncer } = createSyncer(syncConfig);
    registerSyncChangeHooks({
      syncSubDb: db,
      syncableDBTables: [items],
      clientId: "client-1",
      nextClock: createHlcClock("client-1"),
    });
    await asyncDispatch(
      db,
      freezeSyncV4Upload({
        uploadId: "resumed-upload",
        after: null,
        registeredSyncableTableNameMap: syncConfig.tableNameMap,
        now: Date.now(),
      }),
    );
    const row = { id: "local-edit", title: "Edited before sync resumed" };
    await asyncDispatch(
      db,
      createAction()({
        name: "editBeforeResume",
        args: {},
        handler: function* () {
          yield* upsert(items, [row]);
        },
      })({}),
    );

    const uploaded: ChangesetArrayType = [];
    const requests: string[] = [];
    stubFetch(
      vi.fn(async (input: string | URL | Request, init: RequestInit) => {
        const url = String(input);
        requests.push(url);
        if (url.endsWith("/sessions")) {
          return jsonResponse(sessionResponse("fresh-upload"));
        }
        if (url.includes("/chunks/")) {
          const { payload } = JSON.parse(await requestText(init));
          uploaded.push(...(JSON.parse(payload) as ChangesetArrayType));
          return jsonResponse({});
        }
        if (url.endsWith("/commit")) {
          const { throughCursor } = JSON.parse(await requestText(init));
          return jsonResponse({
            acceptedClientCursor: throughCursor,
            serverRevision: 0,
            download: { type: "inline", changesets: [] },
          });
        }
        throw new Error(`Unexpected sync request: ${url}`);
      }),
    );
    const wake = vi.spyOn(syncer, "forceSync");

    expect(await runSyncV4(syncer)).toBe(false);
    expect(wake).toHaveBeenCalledOnce();
    expect(await asyncDispatch(db, getPendingSyncV4Upload({}))).toBeUndefined();

    expect(await runSyncV4(syncer)).toBe(true);
    expect(requests.filter((url) => url.endsWith("/sessions"))).toHaveLength(1);
    expect(uploaded).toEqual([
      { tableName: items.tableName, data: [expect.objectContaining({ row })] },
    ]);
  });

  it("restarts only a resumed upload that received an actual 404", () => {
    expect(
      shouldRestartFrozenUpload(
        true,
        new SyncHttpError({ status: 404, body: '{"error":"expired"}' }),
      ),
    ).toBe(true);
    expect(
      shouldRestartFrozenUpload(
        true,
        new SyncNetworkError({
          cause: new Error("upstream text happened to contain (404)"),
        }),
      ),
    ).toBe(false);
    expect(
      shouldRestartFrozenUpload(
        true,
        new SyncHttpError({ status: 409, body: '{"error":"conflict"}' }),
      ),
    ).toBe(false);
    expect(
      shouldRestartFrozenUpload(
        false,
        new SyncHttpError({ status: 404, body: '{"error":"expired"}' }),
      ),
    ).toBe(false);
  });

  it("restarts for only the dedicated cursor advancement conflict", () => {
    expect(
      shouldRestartFrozenUpload(
        false,
        new SyncHttpError({
          status: 409,
          body: '{"error":"advanced","code":"SYNC_CLIENT_CURSOR_ADVANCED"}',
        }),
      ),
    ).toBe(true);
    expect(
      shouldRestartFrozenUpload(
        true,
        new SyncHttpError({
          status: 409,
          body: '{"error":"checksum conflict"}',
        }),
      ),
    ).toBe(false);
    expect(
      shouldRestartFrozenUpload(
        true,
        new SyncHttpError({ status: 409, body: "not json" }),
      ),
    ).toBe(false);
  });

  it("discards a cursor-advanced upload and succeeds after a fresh handshake", async () => {
    vi.useFakeTimers();
    const { db, syncer } = createSyncer();
    const requests: string[] = [];
    let handshakes = 0;
    stubFetch(
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        requests.push(url);
        if (url.endsWith("/sessions")) {
          handshakes += 1;
          return jsonResponse(sessionResponse(`upload-${handshakes}`));
        }
        if (url.endsWith("/upload-1/commit")) {
          return jsonResponse(
            {
              error: "Client cursor advanced in another sync session",
              code: "SYNC_CLIENT_CURSOR_ADVANCED",
            },
            409,
          );
        }
        if (url.endsWith("/upload-2/commit")) {
          return jsonResponse({
            acceptedClientCursor: null,
            serverRevision: 0,
            download: { type: "inline", changesets: [] },
          });
        }
        throw new Error(`Unexpected sync request: ${url}`);
      }),
    );

    const synced = statusReached(syncer, "synced");
    const run = syncer.run();
    await vi.advanceTimersByTimeAsync(2_000);
    await synced;
    await syncer.stop();
    await run;

    expect(handshakes).toBe(2);
    expect(requests.filter((url) => url.endsWith("/sessions"))).toHaveLength(2);
    expect(await asyncDispatch(db, getPendingSyncV4Upload({}))).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("syncer notification baseline", () => {
  const verifyPendingNotificationStartsNextSession = async (
    notify: (syncer: Syncer) => void,
  ) => {
    vi.useFakeTimers();
    const { syncer } = createSyncer();
    const access = syncer as unknown as SyncerTestAccess;
    const firstSession = deferred();
    const phases: string[] = [];
    syncer.status.subscribe((status) => phases.push(status.phase));
    let sessions = 0;
    vi.spyOn(access, "syncV4").mockImplementation(() => {
      sessions += 1;
      if (sessions === 1) {
        return Effect.promise(() => firstSession.promise).pipe(Effect.as(true));
      }
      void syncer.stop();
      return Effect.never;
    });

    const run = syncer.run();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sessions).toBe(1);

    notify(syncer);
    firstSession.resolve();
    await vi.waitFor(() => expect(sessions).toBe(2));
    expect(phases).not.toContain("synced");

    // No poll interval was advanced: the notification that arrived before the
    // wait subscriptions were installed started this session immediately.
    expect(vi.getTimerCount()).toBe(0);
    await run;
  };

  it("does not rerun for a notification the session already covered", async () => {
    vi.useFakeTimers();
    const { syncer } = createSyncer();
    let sessions = 0;
    vi.spyOn(
      syncer as unknown as SyncerTestAccess,
      "syncV4",
    ).mockImplementation(() => {
      sessions += 1;
      return Effect.succeed(true);
    });

    const run = syncer.run();
    syncer.forceSync();
    await vi.advanceTimersByTimeAsync(2_000);

    expect(sessions).toBe(1);
    expect(syncer.status.get().phase).toBe("synced");
    await stop(syncer, run);
  });

  it("resubscribes after a failed subscription once a session completes", async () => {
    vi.useFakeTimers();
    const { syncer } = createSyncer();
    let sessions = 0;
    vi.spyOn(
      syncer as unknown as SyncerTestAccess,
      "syncV4",
    ).mockImplementation(() => {
      sessions += 1;
      return Effect.succeed(true);
    });

    const run = syncer.run();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(env.serverChanges.watches()).toBe(1);

    // A failure starts no session itself, so a server that keeps rejecting
    // the subscription is retried at most once per session.
    env.serverChanges.emit({ _tag: "Failed", cause: new Error("not found") });
    await vi.advanceTimersByTimeAsync(0);
    expect(sessions).toBe(1);

    syncer.forceSync();
    await vi.waitFor(() => expect(sessions).toBe(2));
    await vi.waitFor(() => expect(env.serverChanges.watches()).toBe(2));

    env.serverChanges.emit({ _tag: "ChangesAvailable" });
    await vi.waitFor(() => expect(sessions).toBe(3));
    expect(env.serverChanges.watches()).toBe(2);
    await stop(syncer, run);
  });

  it("spaces out sessions woken by repeated subscription starts", async () => {
    vi.useFakeTimers();
    const { syncer } = createSyncer();
    let sessions = 0;
    vi.spyOn(
      syncer as unknown as SyncerTestAccess,
      "syncV4",
    ).mockImplementation(() => {
      sessions += 1;
      return Effect.succeed(true);
    });

    const run = syncer.run();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sessions).toBe(1);

    env.serverChanges.emit({ _tag: "Started" });
    await vi.waitFor(() => expect(sessions).toBe(2));

    // A reconnecting socket restarts subscriptions over and over; the missed
    // changes they stand for are synced later instead of on every restart.
    for (let restart = 0; restart < 5; restart += 1) {
      env.serverChanges.emit({ _tag: "Started" });
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(sessions).toBe(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sessions).toBe(3);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sessions).toBe(3);
    await stop(syncer, run);
  });

  it("preserves a WebSocket notification emitted while sync is pending", async () => {
    await verifyPendingNotificationStartsNextSession(() => {
      env.serverChanges.emit({ _tag: "ChangesAvailable" });
    });
  });

  it("preserves a local notification emitted while sync is pending", async () => {
    await verifyPendingNotificationStartsNextSession((syncer) => {
      syncer.forceSync();
    });
  });
});
