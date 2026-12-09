import {
  DB,
  defineTable,
  execSync,
  selectAsync,
  selectFrom,
  SubscribableDB,
  createSelector,
  v,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import {
  changesTable,
  formatHlc,
  syncStateTable,
  type Change,
} from "@will-be-done/slices/common";
import { Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { BackupDatabase, TabChannels } from "@/services/browser";
import {
  makeTestLogger,
  makeTestPage,
  makeTestServerChanges,
  makeTestTabs,
  testAuthSession,
  testHttpClient,
} from "@/services/testing";
import { DatabaseError } from "./database";
import { makeStoreRegistry, StoreStorage } from "./storeRegistry";
import { syncChannelName } from "./syncCompatibility";
import { clientSyncV4Tables } from "./syncV4Tables";
import type { SyncConfig } from "./syncTypes";

const setup = ({
  readsSettled = Effect.void,
  preloadTables,
}: {
  readsSettled?: Effect.Effect<void>;
  preloadTables?: SubscribableDB["preloadTables"];
} = {}) => {
  const tabs = makeTestTabs();
  const page = makeTestPage();
  const opened: string[] = [];
  const storage = Layer.succeed(StoreStorage, {
    driverKind: () => Effect.succeed("indexeddb"),
    clientId: () => "client-1",
    readsSettled: () => readsSettled,
    open: (dbName, syncConfig) =>
      Effect.sync(() => {
        opened.push(dbName);
        const db = new SubscribableDB(new DB(new BptreeInmemDriver()));
        execSync(db.loadTables(syncConfig.persistDBTables));
        if (preloadTables) db.preloadTables = preloadTables;
        return db;
      }),
  });
  const registry = makeStoreRegistry(
    Layer.mergeAll(
      storage,
      tabs.layer,
      page.layer,
      makeTestServerChanges().layer,
      makeTestLogger().layer,
      testAuthSession(),
      // The sync loop may start; its requests never answer.
      testHttpClient(() => () => new Promise<Response>(() => {})),
      Layer.succeed(BackupDatabase, new IDBFactory()),
      Digest.layerWebCrypto,
    ),
  );
  return { registry, tabs, page, opened };
};

const itemsTable = defineTable("registry_test_items", {
  id: v.string(),
  title: v.string(),
}).index("byIds", ["id"]);
const itemById = createSelector()({
  name: "registryTestItem",
  args: { id: v.string() },
  handler: function* ({ id }) {
    return yield* selectFrom(itemsTable, "byId")
      .where((q) => q.eq("id", id))
      .firstOr(null);
  },
});

const userConfig = (
  dbId: string,
  afterInit: SyncConfig["afterInit"] = Effect.void,
): SyncConfig => ({
  dbId,
  dbType: "user",
  persistDBTables: [changesTable, syncStateTable, ...clientSyncV4Tables],
  syncableDBTables: [],
  tableNameMap: {},
  afterInit,
});

// Lets every queued microtask and forked fiber run.
const flushTasks = () => new Promise((resolve) => setImmediate(resolve));

const itemsConfig = (dbId: string): SyncConfig => ({
  ...userConfig(dbId),
  persistDBTables: [
    itemsTable,
    changesTable,
    syncStateTable,
    ...clientSyncV4Tables,
  ],
  syncableDBTables: [itemsTable],
  tableNameMap: { [itemsTable.tableName]: itemsTable },
  deferredPreload: [{ table: changesTable, scanIndex: "byUpdatedAtId" }],
  disableSync: true,
});

const otherTabItem = { id: "item-1", title: "From another tab" };

const itemOf = (db: SubscribableDB) =>
  selectAsync(db, { selector: itemById, args: { id: otherTabItem.id } });

const postOtherTabItem = (tabs: ReturnType<typeof makeTestTabs>) => {
  const clock = formatHlc({
    physical: 1_700_000_000_000,
    logical: 0,
    actorId: "other-tab",
  });
  const change: Change = {
    id: `${itemsTable.tableName}:${otherTabItem.id}`,
    entityId: otherTabItem.id,
    tableName: itemsTable.tableName,
    createdAt: clock,
    updatedAt: clock,
    deletedAt: null,
    clientId: "other-tab",
    changes: { id: clock, title: clock },
  };
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const channel = yield* (yield* TabChannels).channel(
          syncChannelName("changes", "client-1"),
        );
        channel.post({
          changeset: [
            {
              tableName: itemsTable.tableName,
              data: [{ row: otherTabItem, change }],
            },
          ],
        });
      }),
    ).pipe(Effect.provide(tabs.layer)),
  );
};

describe("store registry", () => {
  it("tears down a failed startup so a retry runs a single sync loop", async () => {
    const { registry, tabs, page } = setup();
    let attempts = 0;
    const config = userConfig(
      "user-1",
      Effect.suspend(() =>
        attempts++ === 0
          ? Effect.die(new Error("preload failed"))
          : Effect.void,
      ),
    );

    await expect(registry.init(config)).rejects.toThrow("preload failed");
    // The syncer, cross-tab channel, persist queue, and backup all released.
    expect(tabs.openChannels()).toBe(0);
    expect(page.listeners()).toBe(0);

    const db = await registry.init(config);
    const channels = tabs.openChannels();
    expect(channels).toBeGreaterThan(0);
    expect(await registry.init(config)).toBe(db);
    expect(tabs.openChannels()).toBe(channels);
  });

  it("rejects with the local database's own error", async () => {
    const { registry } = setup();
    const quota = new Error("quota exceeded");

    await expect(
      registry.init(
        userConfig("user-3", Effect.fail(new DatabaseError({ cause: quota }))),
      ),
    ).rejects.toBe(quota);
  });

  it("merges other tabs' changes only after the deferred preload", async () => {
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const { registry, tabs } = setup({
      readsSettled: Effect.promise(() => settled),
    });
    const db = await registry.init(itemsConfig("user-4"));

    await postOtherTabItem(tabs);
    await flushTasks();
    expect(await itemOf(db)).toBeNull();

    settle();
    await flushTasks();
    expect(await itemOf(db)).toEqual(otherTabItem);
  });

  it("retries a failed deferred preload and merges only once it succeeds", async () => {
    let attempts = 0;
    let retried!: () => void;
    const retriedPromise = new Promise<void>((resolve) => {
      retried = resolve;
    });
    const { registry, tabs } = setup({
      preloadTables: (() => {
        if (attempts++ === 0) throw new Error("storage busy");
        retried();
        return [][Symbol.iterator]();
      }) as unknown as SubscribableDB["preloadTables"],
    });
    const db = await registry.init(itemsConfig("user-5"));

    await postOtherTabItem(tabs);
    await flushTasks();
    expect(attempts).toBe(1);
    expect(await itemOf(db)).toBeNull();

    await retriedPromise;
    await flushTasks();
    expect(await itemOf(db)).toEqual(otherTabItem);
  });

  it("starts one store for concurrent calls with the same config", async () => {
    const { registry, opened } = setup();
    const config = userConfig("user-2");

    const [first, second] = await Promise.all([
      registry.init(config),
      registry.init(config),
    ]);

    expect(second).toBe(first);
    expect(opened).toEqual(["user-user-2"]);
  });
});
