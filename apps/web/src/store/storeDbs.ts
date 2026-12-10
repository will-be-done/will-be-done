import {
  asyncDispatch,
  DB,
  execAsync,
  HybridDB,
  selectAsync,
  SubscribableDB,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { exposeHyperDBTraces } from "@will-be-done/hyperdb/tracing";
import { hyperDBStrictOptions } from "@will-be-done/slices";
import { currentUserTrait, dbIdTrait } from "@will-be-done/slices/traits";
import { getDevtoolsEnabled } from "@/lib/devtools";
import { openPersistentDriver } from "./persistentDriver";
import type { SyncConfig } from "./syncTypes";
import {
  areSpaceStorageMigrationsApplied,
  migrateLegacySpaceStorage,
  migrateSearchIndex,
  spaceMigrationsTable,
  spaceStorageMigrationTables,
} from "@will-be-done/slices/space";

const startupQueues = new Map<string, Promise<void>>();

let tracesExposed = false;

const READS_QUIET_MS = 50;
const READS_SETTLE_MAX_MS = 3000;

// Hidden tabs pause animation frames; the timer keeps this from waiting until
// the tab is shown.
const nextFrame = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 100);
    if (typeof requestAnimationFrame !== "undefined") {
      requestAnimationFrame(() => resolve());
    }
  });

const readsSettledByDB = new WeakMap<SubscribableDB, () => Promise<void>>();

// Resolves once a frame has painted and no read has fallen through to storage
// for a short while: the page's first queries are done.
export const readsSettled = (db: SubscribableDB): Promise<void> =>
  readsSettledByDB.get(db)?.() ?? Promise.resolve();

export async function withStoreStartupLock<T>(
  dbName: string,
  callback: () => Promise<T>,
): Promise<T> {
  const lockName = `will-be-done:store-startup:${dbName}`;
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(lockName, callback);
  }

  const previous = startupQueues.get(lockName) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(callback);
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  startupQueues.set(lockName, settled);

  try {
    return await result;
  } finally {
    if (startupQueues.get(lockName) === settled) {
      startupQueues.delete(lockName);
    }
  }
}

export const createStoreDbs = async (
  dbName: string,
  syncConfig: SyncConfig,
  preparePersistentDB?: (db: DB) => Promise<void>,
) => {
  const tracer =
    process.env.NODE_ENV === "development" || getDevtoolsEnabled()
      ? "default"
      : "disabled";
  const traits = [
    dbIdTrait(syncConfig.dbType, syncConfig.dbId),
    ...(syncConfig.access?.kind === "member"
      ? [currentUserTrait(syncConfig.access.userId)]
      : []),
  ];
  if (tracer !== "disabled" && !tracesExposed) {
    // Agents and e2e tests read traces from globalThis.__hyperdbTraces.
    exposeHyperDBTraces({ record: true, maxTraces: 10_000 });
    tracesExposed = true;
  }

  const persistentDB = await withStoreStartupLock(dbName, async () => {
    const persistentDriver = await openPersistentDriver(dbName);
    const createPersistentDB = (dbName: string) =>
      new DB(persistentDriver, {
        traits,
        tracer,
        ...hyperDBStrictOptions,
        dbName,
      });

    if (syncConfig.dbType === "space") {
      const migrationDB = createPersistentDB(`${syncConfig.dbType}-migration`);
      await execAsync(migrationDB.loadTables([spaceMigrationsTable]));
      const migrationApplied = await selectAsync(migrationDB, {
        selector: areSpaceStorageMigrationsApplied,
        args: {},
      });

      if (!migrationApplied) {
        await execAsync(migrationDB.loadTables(spaceStorageMigrationTables));
        await asyncDispatch(migrationDB, migrateLegacySpaceStorage({}));
      }
    }

    const db = createPersistentDB(syncConfig.dbType);
    await execAsync(db.loadTables(syncConfig.persistDBTables));
    await preparePersistentDB?.(db);
    if (syncConfig.dbType === "space") await migrateSearchIndex(db);
    return db;
  });

  const cacheDB = new DB(new BptreeInmemDriver(), {
    traits,
    tracer,
    ...hyperDBStrictOptions,
    dbName: `${syncConfig.dbType}-cache`,
  });
  let lastStorageReadAt = 0;
  const syncSubDb = new SubscribableDB(
    new HybridDB(persistentDB, cacheDB, {
      uncachedTables: syncConfig.uncachedTables,
      debug: (event) => {
        if (event.type === "persistent-scan") {
          lastStorageReadAt = performance.now();
        }
      },
    }),
  );
  readsSettledByDB.set(syncSubDb, async () => {
    const start = performance.now();
    await nextFrame();
    await nextFrame();
    for (;;) {
      const now = performance.now();
      const quietFor = now - lastStorageReadAt;
      if (quietFor >= READS_QUIET_MS || now - start >= READS_SETTLE_MAX_MS) {
        return;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, READS_QUIET_MS - quietFor),
      );
    }
  });
  await execAsync(syncSubDb.loadTables(syncConfig.persistDBTables));

  // const canPreloadChanges = syncConfig.persistDBTables.includes(changesTable);
  // const canPreloadDailyEntries =
  //   syncConfig.persistDBTables.includes(dailyEntriesTable);

  // syncSubDb.afterScan(
  //   function* (_db, table, _indexName, _clauses, _selectOptions, results) {
  //     if (
  //       !canPreloadChanges ||
  //       table === changesTable ||
  //       results.length === 0
  //     ) {
  //       return;
  //     }
  //
  //     yield* preloadEntities({
  //       ids: results.map((row) => row.id),
  //       tableName: table.tableName,
  //       preloadDailyEntries:
  //         table === tasksTable && canPreloadDailyEntries,
  //     });
  //   },
  // );

  return { persistentDB, syncSubDb };
};
