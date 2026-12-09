import {
  execAsync,
  noop,
  type SubscribableDB,
  type TableDefinition,
} from "@will-be-done/hyperdb";
import {
  changeId,
  changesTable,
  type Change,
} from "@will-be-done/slices/common";
import type { SyncConfig } from "./syncTypes";

type EntityRefs = ReadonlyMap<TableDefinition, readonly string[]>;

export type ChangeRecords = {
  // Whether `change` is the record this tab holds with its cached row. A scan
  // that reads `changes` from storage can return another tab's newer record.
  readonly isHeldWithRow: (change: Change) => boolean;
  // Rereads the entities' rows and change records from storage in one read,
  // replacing the cached rows. Only for records not held with their row: this
  // tab has no edit or merge of them that storage could lack.
  readonly loadPairs: (changes: readonly EntityRef[]) => Promise<void>;
  // Rereads every held pair. The deferred preload replaces cached rows from
  // storage without their records; it runs before any merge, so storage holds
  // all this tab knows of them.
  readonly reloadHeld: () => Promise<void>;
};

type EntityRef = Pick<Change, "tableName" | "entityId">;

// The `changes` table stays in storage. A record is loaded together with its
// row, so a merge, an edit or an upload never pairs one tab's clocks with
// another tab's values (docs/sync.md, Cross-window visibility).
export const makeChangeRecords = (
  syncSubDb: SubscribableDB,
  tableNameMap: SyncConfig["tableNameMap"],
): ChangeRecords => {
  const syncable = new Set(Object.values(tableNameMap));
  // Each record this tab loaded, wrote or merged with its row.
  const loaded = new Map<string, Pick<Change, "updatedAt"> & EntityRef>();
  // A refresh mirrors storage: other tabs already have it and nothing here is
  // a local edit.
  const mirror = syncSubDb.withTraits(
    { type: "skip-sync" },
    { type: "cross-tab" },
  ) as SubscribableDB;

  const isHeldWithRow = (change: Change) =>
    loaded.get(change.id)?.updatedAt === change.updatedAt;

  const cachedRecords = async (ids: readonly string[]) =>
    ids.length === 0
      ? []
      : ((await execAsync(
          syncSubDb.intervalScan(
            changesTable,
            "byId",
            ids.map((id) => ({ eq: [{ col: "id", val: id }] })),
          ),
        )) as Change[]);

  syncSubDb.subscribe((ops) => {
    for (const op of ops) {
      if (op.table !== changesTable) continue;
      if (op.type === "delete") loaded.delete(op.oldValue.id);
      else loaded.set(op.newValue.id, op.newValue as Change);
    }
  });

  const loadEntities = async (entities: EntityRefs, force = false) => {
    const recordIdsByTable = new Map<TableDefinition, Map<string, string>>();
    for (const [table, ids] of entities) {
      recordIdsByTable.set(
        table,
        new Map(ids.map((id) => [changeId(table.tableName, id), id])),
      );
    }
    // Loaded ids are covered by the cache, so reading them costs no storage.
    const current = new Set(
      force
        ? []
        : (
            await cachedRecords(
              [...recordIdsByTable.values()].flatMap((ids) =>
                [...ids.keys()].filter((id) => loaded.has(id)),
              ),
            )
          )
            .filter(isHeldWithRow)
            .map((record) => record.id),
    );
    const reads: { table: TableDefinition; ids: string[] }[] = [];
    const recordIds: string[] = [];
    for (const [table, ids] of recordIdsByTable) {
      const stale = [...ids].filter(([recordId]) => !current.has(recordId));
      if (stale.length === 0) continue;
      reads.push({ table, ids: stale.map(([, id]) => id) });
      recordIds.push(...stale.map(([recordId]) => recordId));
    }
    if (reads.length === 0) return;
    await execAsync(
      mirror.refresh([...reads, { table: changesTable, ids: recordIds }]),
    );
    for (const record of await cachedRecords(recordIds)) {
      loaded.set(record.id, record);
    }
  };

  // Load the records of rows a view reads, so a tap on one finds its record in
  // memory instead of reading storage inside the write.
  let queued = new Map<TableDefinition, Set<string>>();
  let scheduled = false;
  const flush = () => {
    scheduled = false;
    const entities = new Map(
      [...queued].map(([table, ids]) => [table, [...ids]] as const),
    );
    queued = new Map();
    loadEntities(entities).catch((error: unknown) => {
      console.error("Loading change records failed", error);
    });
  };
  syncSubDb.afterScan(
    function* (_db, table, _indexName, _clauses, _opts, rows) {
      if (!syncable.has(table) || table === changesTable) return;
      for (const row of rows) {
        if (loaded.has(changeId(table.tableName, row.id))) continue;
        let ids = queued.get(table);
        if (!ids) queued.set(table, (ids = new Set()));
        ids.add(row.id);
      }
      if (!scheduled && queued.size > 0) {
        scheduled = true;
        setTimeout(flush, 0);
      }
      yield* noop();
    },
  );

  const entitiesOf = (changes: Iterable<EntityRef>) => {
    const entities = new Map<TableDefinition, string[]>();
    for (const { tableName, entityId } of changes) {
      const table = tableNameMap[tableName];
      if (!table) continue;
      const ids = entities.get(table) ?? [];
      ids.push(entityId);
      entities.set(table, ids);
    }
    return entities;
  };

  return {
    isHeldWithRow,
    loadPairs: (changes) => loadEntities(entitiesOf(changes)),
    reloadHeld: () => loadEntities(entitiesOf(loaded.values()), true),
  };
};
