import {
  execAsync,
  noop,
  type SubscribableDB,
  type TableDefinition,
} from "@will-be-done/hyperdb";
import { changeId, changesTable } from "@will-be-done/slices/common";

export type EntityRefs = ReadonlyMap<TableDefinition, readonly string[]>;

export type ChangeRecords = {
  readonly isLoaded: (table: TableDefinition, entityId: string) => boolean;
  // Rereads each entity's row and change record from storage in one read,
  // replacing the cached row. Only for entities whose record is not loaded:
  // this tab has no edit or merge of them that storage could lack.
  readonly loadPairs: (entities: EntityRefs) => Promise<void>;
};

// The `changes` table stays in storage. A record is loaded together with its
// row, so a merge or an edit never pairs one tab's clocks with another tab's
// values (docs/sync.md, Cross-window visibility).
export const makeChangeRecords = (
  syncSubDb: SubscribableDB,
  syncableTables: readonly TableDefinition[],
): ChangeRecords => {
  const syncable = new Set(syncableTables);
  const loaded = new Set<string>();
  // A refresh mirrors storage: other tabs already have it and nothing here is
  // a local edit.
  const mirror = syncSubDb.withTraits(
    { type: "skip-sync" },
    { type: "cross-tab" },
  ) as SubscribableDB;

  const isLoaded = (table: TableDefinition, entityId: string) =>
    loaded.has(changeId(table.tableName, entityId));

  // Records this tab writes, merges, or applies from the server are cached.
  syncSubDb.subscribe((ops) => {
    for (const op of ops) {
      if (op.table !== changesTable) continue;
      loaded.add(op.type === "delete" ? op.oldValue.id : op.newValue.id);
    }
  });

  const loadPairs = async (entities: EntityRefs) => {
    const reads: { table: TableDefinition; ids: string[] }[] = [];
    const recordIds: string[] = [];
    for (const [table, ids] of entities) {
      const missing = [...new Set(ids)].filter((id) => !isLoaded(table, id));
      if (missing.length === 0) continue;
      reads.push({ table, ids: missing });
      recordIds.push(...missing.map((id) => changeId(table.tableName, id)));
    }
    if (reads.length === 0) return;
    await execAsync(
      mirror.refresh([...reads, { table: changesTable, ids: recordIds }]),
    );
    for (const id of recordIds) loaded.add(id);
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
    loadPairs(entities).catch((error: unknown) => {
      console.error("Loading change records failed", error);
    });
  };
  syncSubDb.afterScan(
    function* (_db, table, _indexName, _clauses, _opts, rows) {
      if (!syncable.has(table) || table === changesTable) return;
      for (const row of rows) {
        if (isLoaded(table, row.id)) continue;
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

  return { isLoaded, loadPairs };
};
