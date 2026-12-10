import {
  asyncDispatch,
  createAction,
  createSelector,
  DB,
  defineTable,
  execAsync,
  HybridDB,
  type Op,
  selectAsync,
  selectFrom,
  SubscribableDB,
  upsert,
  v,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import {
  changesTable,
  compareHlc,
  createHlcClock,
  formatHlc,
  type Change,
  type ChangesetArrayType,
  type ClientCursor,
} from "@will-be-done/slices/common";
import { Effect, Exit, Layer, Scope } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageEvents, TabChannels } from "@/services/browser";
import { makeTestLogger, makeTestPage, makeTestTabs } from "@/services/testing";
import { makeChangeRecords } from "./changeRecords";
import { makeCrossTabChanges } from "./crossTabChanges";
import { Database } from "./database";
import { makeLocalPersistQueue } from "./localPersistQueue";
import { freezeSyncV4Upload, getSyncV4UploadChunk } from "./syncActions";
import { registerSyncChangeHooks } from "./syncChangeHooks";
import type { SyncConfig } from "./syncTypes";
import { clientSyncV4Tables } from "./syncV4Tables";
import { waitForPromise } from "./hyperdbTesting";

const scopes: Scope.Closeable[] = [];
const inScope = <A>(
  db: SubscribableDB,
  effect: Effect.Effect<
    A,
    never,
    TabChannels | PageEvents | Database | Scope.Scope
  >,
) => {
  const scope = Scope.makeUnsafe();
  scopes.push(scope);
  return Effect.runSync(
    effect.pipe(
      Scope.provide(scope),
      Effect.provide(
        Layer.mergeAll(
          makeTestTabs().layer,
          makeTestPage().layer,
          makeTestLogger().layer,
          Database.layer(db),
        ),
      ),
    ),
  );
};

const crossTabItemsTable = defineTable("cross_tab_test_items", {
  id: v.string(),
  title: v.string(),
}).index("byIds", ["id"]);
const action = createAction();
const selector = createSelector();
const crossTabState = selector({
  name: "crossTabTestState",
  args: { id: v.string() },
  handler: function* ({ id }) {
    const row = yield* selectFrom(crossTabItemsTable, "byId")
      .where((q) => q.eq("id", id))
      .first();
    const changes = yield* selectFrom(changesTable, "byUpdatedAtId");
    return { row, changes };
  },
});

afterEach(async () => {
  for (const scope of scopes.splice(0)) {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});

describe("cross-tab changes", () => {
  it("broadcasts and wakes sync only after local changes are durable", async () => {
    const primaryDriver = new BptreeInmemDriver();
    const runtime = new HybridDB(
      new DB(primaryDriver),
      new DB(new BptreeInmemDriver()),
    );
    const db = new SubscribableDB(runtime);
    await execAsync(db.loadTables([crossTabItemsTable, changesTable]));
    await execAsync(
      db.preloadTables([
        { table: crossTabItemsTable, scanIndex: "byIds" },
        { table: changesTable, scanIndex: "byUpdatedAtId" },
      ]),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const begin = primaryDriver.beginTx.bind(primaryDriver);
    vi.spyOn(primaryDriver, "beginTx").mockImplementation(function* () {
      const tx = yield* begin();
      const commit = tx.commit.bind(tx);
      tx.commit = function* () {
        yield* waitForPromise(gate);
        yield* commit();
      };
      return tx;
    });
    const postChanges = vi.fn();
    const onPersisted = vi.fn();
    const queue = inScope(
      db,
      makeLocalPersistQueue({ postChanges, onPersisted }),
    );
    const clock = createHlcClock("sender")();
    const row = { id: "local", title: "Visible before persistence" };
    const change: Change = {
      id: `${crossTabItemsTable.tableName}:${row.id}`,
      entityId: row.id,
      tableName: crossTabItemsTable.tableName,
      createdAt: clock,
      updatedAt: clock,
      deletedAt: null,
      clientId: "sender",
      changes: { id: clock, title: clock },
    };
    await asyncDispatch(
      db,
      action({
        name: "writePendingCrossTabChange",
        args: {},
        handler: function* () {
          yield* upsert(crossTabItemsTable, [row]);
          yield* upsert(changesTable, [change]);
        },
      })({}),
    );
    try {
      expect(
        (
          await selectAsync(db, {
            selector: crossTabState,
            args: { id: row.id },
          })
        ).row,
      ).toEqual(row);
      expect(postChanges).not.toHaveBeenCalled();
      expect(onPersisted).not.toHaveBeenCalled();
    } finally {
      release();
      await execAsync(runtime.waitForPersistence());
    }
    await Effect.runPromise(queue.drain);
    expect(postChanges).toHaveBeenCalledExactlyOnceWith({
      changeset: [
        { tableName: crossTabItemsTable.tableName, data: [{ row, change }] },
      ],
    });
    expect(onPersisted).toHaveBeenCalledOnce();
  });

  it("publishes an applied server download without waking the local upload", async () => {
    const db = new SubscribableDB(new DB(new BptreeInmemDriver()));
    await execAsync(db.loadTables([crossTabItemsTable, changesTable]));
    const postChanges = vi.fn();
    const onPersisted = vi.fn();
    inScope(db, makeLocalPersistQueue({ postChanges, onPersisted }));
    const clock = createHlcClock("server")();
    const row = { id: "downloaded", title: "From the server" };
    const change: Change = {
      id: `${crossTabItemsTable.tableName}:${row.id}`,
      entityId: row.id,
      tableName: crossTabItemsTable.tableName,
      createdAt: clock,
      updatedAt: clock,
      deletedAt: null,
      clientId: "leader",
      changes: { id: clock, title: clock },
    };
    const applyDownload = action({
      name: "applyDownloadedCrossTabChange",
      args: {},
      handler: function* () {
        yield* upsert(crossTabItemsTable, [row]);
        yield* upsert(changesTable, [change]);
      },
    })({});

    await Effect.runPromise(
      Database.make(db).dispatch(applyDownload, { skipSync: true }),
    );
    expect(postChanges).toHaveBeenCalledExactlyOnceWith({
      changeset: [
        { tableName: crossTabItemsTable.tableName, data: [{ row, change }] },
      ],
    });
    expect(onPersisted).not.toHaveBeenCalled();

    // A merge received from another tab must not echo back to the tabs.
    await Effect.runPromise(
      Database.make(db).dispatch(applyDownload, {
        skipSync: true,
        fromOtherTab: true,
      }),
    );
    expect(postChanges).toHaveBeenCalledOnce();
  });

  // The web runtime keeps changes resident and loads mindmap tables on demand.
  it.each([{ itemsResidency: "preloaded" }, { itemsResidency: "on demand" }])(
    "publishes an externally persisted $itemsResidency row without creating a local echo",
    async ({ itemsResidency }) => {
      const driver = new BptreeInmemDriver();
      const senderDB = new DB(driver);
      const receiverPersistentDB = new DB(driver);
      await execAsync(senderDB.loadTables([crossTabItemsTable, changesTable]));
      await execAsync(
        receiverPersistentDB.loadTables([crossTabItemsTable, changesTable]),
      );

      const receiverDB = new SubscribableDB(
        new HybridDB(receiverPersistentDB, new DB(new BptreeInmemDriver())),
      );
      await execAsync(
        receiverDB.loadTables([crossTabItemsTable, changesTable]),
      );
      await execAsync(
        receiverDB.preloadTables([
          { table: changesTable, scanIndex: "byUpdatedAtId" },
          ...(itemsResidency === "preloaded"
            ? [{ table: crossTabItemsTable, scanIndex: "byIds" } as const]
            : []),
        ]),
      );

      const nextClock = createHlcClock("receiver", undefined, {
        wallTime: () => 1_700_000_000_100,
        monotonicTime: () => 0,
      });
      registerSyncChangeHooks({
        syncSubDb: receiverDB,
        syncableDBTables: [crossTabItemsTable],
        clientId: "receiver",
        nextClock,
      });

      const syncConfig = {
        dbId: "cross-tab-test",
        dbType: "user",
        persistDBTables: [crossTabItemsTable, changesTable],
        syncableDBTables: [crossTabItemsTable],
        tableNameMap: { [crossTabItemsTable.tableName]: crossTabItemsTable },
        afterInit: Effect.void,
      } satisfies SyncConfig;
      const publications: (readonly Op[])[] = [];
      const onApplied = vi.fn(() => {
        expect(publications).not.toHaveLength(0);
      });
      const crossTabChanges = inScope(
        receiverDB,
        makeCrossTabChanges({
          ready: Effect.void,
          clientId: "receiver",
          syncConfig,
          nextClock,
          onApplied,
        }),
      );
      const postChanges = vi.spyOn(crossTabChanges, "postChanges");
      inScope(
        receiverDB,
        makeLocalPersistQueue({
          postChanges: crossTabChanges.postChanges,
          onPersisted: vi.fn(),
        }),
      );

      receiverDB.subscribe((ops) => publications.push(ops));

      const incomingClock = formatHlc({
        physical: 1_700_000_000_000,
        logical: 1,
        actorId: "sender",
      });
      const row = { id: "shared", title: "From sender" };
      const change: Change = {
        id: `${crossTabItemsTable.tableName}:${row.id}`,
        entityId: row.id,
        tableName: crossTabItemsTable.tableName,
        createdAt: incomingClock,
        updatedAt: incomingClock,
        deletedAt: null,
        clientId: "sender",
        changes: { id: incomingClock, title: incomingClock },
      };
      const changeset = [
        {
          tableName: crossTabItemsTable.tableName,
          data: [{ row, change }],
        },
      ] satisfies ChangesetArrayType;

      await asyncDispatch(
        senderDB,
        action({
          name: "persistCrossTabTestChange",
          args: {},
          handler: function* () {
            yield* upsert(crossTabItemsTable, [row]);
            yield* upsert(changesTable, [change]);
          },
        })({}),
      );

      await Effect.runPromise(crossTabChanges.applyChanges({ changeset }));

      const state = await selectAsync(receiverDB, {
        selector: crossTabState,
        args: { id: row.id },
      });
      expect(state.row).toEqual(row);
      expect(state.changes).toEqual([
        expect.objectContaining({
          ...change,
          updatedAt: expect.any(String),
        }),
      ]);
      expect(
        publications
          .flat()
          .some(
            (op) =>
              op.table === crossTabItemsTable &&
              "newValue" in op &&
              op.newValue.id === row.id,
          ),
      ).toBe(true);
      expect(postChanges).not.toHaveBeenCalled();
      expect(onApplied).toHaveBeenCalledOnce();
    },
  );

  describe("with changes kept in storage", () => {
    const otherClock = formatHlc({
      physical: 1_700_000_000_000,
      logical: 1,
      actorId: "other-tab",
    });
    const syncConfig = {
      dbId: "cross-tab-test",
      dbType: "user",
      persistDBTables: [crossTabItemsTable, changesTable],
      syncableDBTables: [crossTabItemsTable],
      tableNameMap: { [crossTabItemsTable.tableName]: crossTabItemsTable },
      afterInit: Effect.void,
    } satisfies SyncConfig;
    const recordOf = (row: { id: string }, changes: Record<string, string>) =>
      ({
        id: `${crossTabItemsTable.tableName}:${row.id}`,
        entityId: row.id,
        tableName: crossTabItemsTable.tableName,
        createdAt: otherClock,
        updatedAt: Object.values(changes).sort().at(-1)!,
        deletedAt: null,
        clientId: "other-tab",
        changes,
      }) satisfies Change;
    const writeTo = (
      db: DB,
      row: { id: string; title: string },
      change: Change,
    ) =>
      asyncDispatch(
        db,
        action({
          name: "writeStoredPair",
          args: {},
          handler: function* () {
            yield* upsert(crossTabItemsTable, [row]);
            yield* upsert(changesTable, [change]);
          },
        })({}),
      );

    // A tab that cached the row at startup, before another tab changed it.
    const openReceiver = async () => {
      const driver = new BptreeInmemDriver();
      const otherTab = new DB(driver);
      await execAsync(otherTab.loadTables([crossTabItemsTable, changesTable]));
      const db = new SubscribableDB(
        new HybridDB(new DB(driver), new DB(new BptreeInmemDriver())),
      );
      await execAsync(db.loadTables([crossTabItemsTable, changesTable]));
      const original = { id: "shared", title: "Original" };
      await writeTo(
        otherTab,
        original,
        recordOf(original, { id: otherClock, title: otherClock }),
      );
      await execAsync(
        db.preloadTables([{ table: crossTabItemsTable, scanIndex: "byIds" }]),
      );
      await execAsync(db.preloadIds([changesTable]));
      const nextClock = createHlcClock("receiver");
      registerSyncChangeHooks({
        syncSubDb: db,
        syncableDBTables: [crossTabItemsTable],
        clientId: "receiver",
        nextClock,
      });
      const changeRecords = makeChangeRecords(db, syncConfig.tableNameMap);
      const edited = { ...original, title: "Edited elsewhere" };
      const editClock = formatHlc({
        physical: 1_700_000_000_500,
        logical: 0,
        actorId: "other-tab",
      });
      const editedChange = recordOf(edited, {
        id: otherClock,
        title: editClock,
      });
      await writeTo(otherTab, edited, editedChange);
      return { db, nextClock, changeRecords, edited, editedChange };
    };

    it.each([{ leader: false }, { leader: true }])(
      "takes another tab's stored pair for a record not in memory (leader: $leader)",
      async ({ leader }) => {
        const { db, nextClock, changeRecords, edited, editedChange } =
          await openReceiver();
        const publications: (readonly Op[])[] = [];
        db.subscribe((ops) => publications.push(ops));
        const crossTabChanges = inScope(
          db,
          makeCrossTabChanges({
            ready: Effect.void,
            clientId: "receiver",
            syncConfig,
            nextClock,
            onApplied: vi.fn(),
            changeRecords,
            isLeader: () => leader,
          }),
        );
        const postChanges = vi.spyOn(crossTabChanges, "postChanges");
        inScope(
          db,
          makeLocalPersistQueue({
            postChanges: crossTabChanges.postChanges,
            onPersisted: vi.fn(),
          }),
        );

        await Effect.runPromise(
          crossTabChanges.applyChanges({
            changeset: [
              {
                tableName: crossTabItemsTable.tableName,
                data: [{ row: edited, change: editedChange }],
              },
            ],
          }),
        );

        const state = await selectAsync(db, {
          selector: crossTabState,
          args: { id: edited.id },
        });
        expect(state.row).toEqual(edited);
        expect(state.changes).toEqual([
          { ...editedChange, updatedAt: expect.any(String) },
        ]);
        // Only the leader stamps a receipt clock, so it uploads the record.
        expect(
          compareHlc(state.changes[0]!.updatedAt, editedChange.updatedAt),
        ).toBe(leader ? 1 : 0);
        expect(
          publications
            .flat()
            .some(
              (op) => op.table === crossTabItemsTable && op.type === "upsert",
            ),
        ).toBe(true);
        expect(postChanges).not.toHaveBeenCalled();
      },
    );

    it("loads a viewed row's record with its stored row, so an edit keeps the other tab's field", async () => {
      const notesTable = defineTable("cross_tab_test_notes", {
        id: v.string(),
        title: v.string(),
        note: v.string(),
      }).index("byIds", ["id"]);
      const noteById = selector({
        name: "crossTabTestNote",
        args: { id: v.string() },
        handler: function* ({ id }) {
          return yield* selectFrom(notesTable, "byId")
            .where((q) => q.eq("id", id))
            .first();
        },
      });
      const driver = new BptreeInmemDriver();
      const otherTab = new DB(driver);
      await execAsync(otherTab.loadTables([notesTable, changesTable]));
      const db = new SubscribableDB(
        new HybridDB(new DB(driver), new DB(new BptreeInmemDriver())),
      );
      await execAsync(db.loadTables([notesTable, changesTable]));
      const writePair = (
        row: Record<string, string> & { id: string },
        change: Change,
      ) =>
        asyncDispatch(
          otherTab,
          action({
            name: "writeStoredNote",
            args: {},
            handler: function* () {
              yield* upsert(notesTable, [row as never]);
              yield* upsert(changesTable, [change]);
            },
          })({}),
        );
      const record = (titleClock: string): Change => ({
        id: `${notesTable.tableName}:shared`,
        entityId: "shared",
        tableName: notesTable.tableName,
        createdAt: otherClock,
        updatedAt: titleClock,
        deletedAt: null,
        clientId: "other-tab",
        changes: { id: otherClock, title: titleClock, note: otherClock },
      });
      const original = { id: "shared", title: "Original", note: "" };
      await writePair(original, record(otherClock));
      await execAsync(
        db.preloadTables([{ table: notesTable, scanIndex: "byIds" }]),
      );
      await execAsync(db.preloadIds([changesTable]));
      registerSyncChangeHooks({
        syncSubDb: db,
        syncableDBTables: [notesTable],
        clientId: "receiver",
        nextClock: createHlcClock("receiver"),
      });
      makeChangeRecords(db, { [notesTable.tableName]: notesTable });

      // Another tab renames the note; its broadcast has not arrived here.
      const editClock = formatHlc({
        physical: 1_700_000_000_500,
        logical: 0,
        actorId: "other-tab",
      });
      await writePair({ ...original, title: "Renamed" }, record(editClock));

      const refreshed = new Promise<void>((resolve) => {
        db.subscribe((ops) => {
          if (ops.some((op) => op.table === notesTable)) resolve();
        });
      });
      // The view reads the stale cached row; its record loads behind it.
      await selectAsync(db, { selector: noteById, args: { id: "shared" } });
      await refreshed;

      await asyncDispatch(
        db,
        action({
          name: "editNoteOnThisTab",
          args: {},
          handler: function* () {
            const row = yield* selectFrom(notesTable, "byId")
              .where((q) => q.eq("id", "shared"))
              .first();
            yield* upsert(notesTable, [{ ...row!, note: "Mine" }]);
          },
        })({}),
      );
      await expect(
        selectAsync(db, { selector: noteById, args: { id: "shared" } }),
      ).resolves.toEqual({ id: "shared", title: "Renamed", note: "Mine" });
    });

    // A leader holding the shared row with its record, before another tab
    // renames it.
    const openLeader = async () => {
      const driver = new BptreeInmemDriver();
      const tables = [crossTabItemsTable, changesTable, ...clientSyncV4Tables];
      const otherTab = new DB(driver);
      await execAsync(otherTab.loadTables(tables));
      const db = new SubscribableDB(
        new HybridDB(new DB(driver), new DB(new BptreeInmemDriver())),
      );
      await execAsync(db.loadTables(tables));
      const original = { id: "shared", title: "Original" };
      await writeTo(
        otherTab,
        original,
        recordOf(original, { id: otherClock, title: otherClock }),
      );
      await execAsync(
        db.preloadTables([{ table: crossTabItemsTable, scanIndex: "byIds" }]),
      );
      await execAsync(db.preloadIds([changesTable]));
      const nextClock = createHlcClock("leader");
      registerSyncChangeHooks({
        syncSubDb: db,
        syncableDBTables: [crossTabItemsTable],
        clientId: "leader",
        nextClock,
      });
      const changeRecords = makeChangeRecords(db, syncConfig.tableNameMap);
      const shared = [
        { tableName: crossTabItemsTable.tableName, entityId: original.id },
      ];
      await changeRecords.loadPairs(shared);

      const edited = { ...original, title: "Renamed" };
      const editedChange = recordOf(edited, {
        id: otherClock,
        title: formatHlc({
          physical: 1_700_000_000_500,
          logical: 0,
          actorId: "other-tab",
        }),
      });
      const renameElsewhere = () => writeTo(otherTab, edited, editedChange);

      const freeze = async (uploadId: string, after: ClientCursor | null) => {
        const frozen = await asyncDispatch(
          db,
          freezeSyncV4Upload({
            uploadId,
            after,
            registeredSyncableTableNameMap: syncConfig.tableNameMap,
            now: 0,
            isHeldWithRow: changeRecords.isHeldWithRow,
            observeClock: (clock) => nextClock.observe([clock]),
          }),
        );
        const chunk = await asyncDispatch(
          db,
          getSyncV4UploadChunk({ uploadId, sequence: 0 }),
        );
        return {
          frozen,
          uploaded: chunk
            ? (JSON.parse(chunk.payload) as ChangesetArrayType).flatMap(
                ({ data }) => data,
              )
            : [],
        };
      };
      return {
        db,
        otherTab,
        nextClock,
        changeRecords,
        shared,
        edited,
        editedChange,
        renameElsewhere,
        freeze,
      };
    };

    it("uploads another tab's stored record only with its stored row", async () => {
      const {
        otherTab,
        changeRecords,
        shared,
        edited,
        editedChange,
        renameElsewhere,
        freeze,
      } = await openLeader();
      // A held record that sorts before the rename: an upload of it alone
      // could split one transaction across two server commits.
      const early = { id: "early", title: "Early" };
      const earlyChange = recordOf(early, {
        id: otherClock,
        title: otherClock,
      });
      await writeTo(otherTab, early, earlyChange);
      const earlyRef = {
        tableName: crossTabItemsTable.tableName,
        entityId: early.id,
      };
      await changeRecords.loadPairs([earlyRef]);
      // Its broadcast has not arrived here.
      await renameElsewhere();

      const first = await freeze("first", null);
      expect(first.uploaded).toEqual([]);
      expect(first.frozen).toEqual({ notHeld: [editedChange] });

      await changeRecords.loadPairs(shared);
      const second = await freeze("second", null);
      expect(second.uploaded).toEqual(
        expect.arrayContaining([
          { change: earlyChange, row: early },
          { change: editedChange, row: edited },
        ]),
      );
    });

    it("rereads held pairs after the preload replaces their rows", async () => {
      const { db, changeRecords, edited, editedChange, renameElsewhere } =
        await openLeader();
      await renameElsewhere();
      // The deferred preload pages rows in from storage without records.
      await execAsync(
        db.preloadTables([{ table: crossTabItemsTable, scanIndex: "byIds" }]),
      );
      await changeRecords.reloadHeld();

      const state = await selectAsync(db, {
        selector: crossTabState,
        args: { id: edited.id },
      });
      expect(state.row).toEqual(edited);
      expect(state.changes).toEqual([editedChange]);
      expect(changeRecords.isHeldWithRow(editedChange)).toBe(true);
    });

    it("uploads a received record stamped below a cursor the leader froze", async () => {
      const { db, otherTab, nextClock, changeRecords, freeze } =
        await openLeader();
      // A record stamped by a tab whose clock runs ahead of this one's, held
      // here with its row, becomes the frozen cursor.
      const ahead = { id: "ahead", title: "Ahead" };
      const aheadClock = formatHlc({
        physical: 9_500_000_000_000,
        logical: 0,
        actorId: "other-tab",
      });
      await writeTo(
        otherTab,
        ahead,
        recordOf(ahead, { id: aheadClock, title: aheadClock }),
      );
      await changeRecords.loadPairs([
        { tableName: crossTabItemsTable.tableName, entityId: ahead.id },
      ]);
      const first = await freeze("first", null);
      expect(first.frozen.snapshot!.changeCount).toBe(2);

      // Another tab creates a row; its clock sorts below the frozen cursor.
      // This tab never held its record, so the merge leaves it as received.
      const theirs = { id: "theirs", title: "Theirs" };
      const theirsChange = recordOf(theirs, {
        id: otherClock,
        title: otherClock,
      });
      await writeTo(otherTab, theirs, theirsChange);
      const crossTabChanges = inScope(
        db,
        makeCrossTabChanges({
          ready: Effect.void,
          clientId: "leader",
          syncConfig,
          nextClock,
          onApplied: vi.fn(),
          changeRecords,
          isLeader: () => true,
        }),
      );
      await Effect.runPromise(
        crossTabChanges.applyChanges({
          changeset: [
            {
              tableName: crossTabItemsTable.tableName,
              data: [{ row: theirs, change: theirsChange }],
            },
          ],
        }),
      );

      expect(
        (await freeze("second", first.frozen.snapshot!.throughCursor)).uploaded,
      ).toEqual([
        {
          change: { ...theirsChange, updatedAt: expect.any(String) },
          row: theirs,
        },
      ]);
    });
  });
});
