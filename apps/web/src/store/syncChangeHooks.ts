import {
  noop,
  type SubscribableDB,
  type TableDefinition,
} from "@will-be-done/hyperdb";
import {
  changesTable,
  getChangeByEntityAndTableName,
  insertChangeFromDelete,
  insertChangeFromInsert,
  insertChangeFromUpdate,
  observedChangeClocks,
  type HlcClock,
  type PrimitiveRow,
} from "@will-be-done/slices/common";

type RegisterSyncChangeHooksArgs = {
  syncSubDb: SubscribableDB;
  syncableDBTables: TableDefinition[];
  clientId: string;
  nextClock: HlcClock;
};

export const registerSyncChangeHooks = ({
  syncSubDb,
  syncableDBTables,
  clientId,
  nextClock,
}: RegisterSyncChangeHooksArgs) => {
  const syncableTables = new Set(syncableDBTables);
  const shouldTrack = (table: TableDefinition, traits: { type: string }[]) =>
    table !== changesTable &&
    syncableTables.has(table) &&
    !traits.some((t) => t.type === "skip-sync");

  // The record may hold another tab's clocks this tab never observed; the edit
  // must stamp after them or it loses to the value it overwrote.
  function* clockAfterRecord(table: TableDefinition, entityId: string) {
    const record = yield* getChangeByEntityAndTableName({
      entityId,
      tableName: table.tableName,
    });
    if (record) nextClock.observe(observedChangeClocks(record));
    return nextClock();
  }

  syncSubDb.afterInsert(function* (db, table, traits, ops) {
    if (!shouldTrack(table, traits)) {
      return;
    }

    for (const op of ops) {
      const row = op.newValue as PrimitiveRow;
      yield* insertChangeFromInsert({
        tableDef: op.table,
        row,
        clientId,
        nextClock: yield* clockAfterRecord(op.table, row.id),
      });
    }

    yield* noop();
  });

  syncSubDb.afterUpsert(function* (db, table, traits, ops) {
    if (!shouldTrack(table, traits)) {
      return;
    }

    for (const op of ops) {
      const newRow = op.newValue as PrimitiveRow;
      const clock = yield* clockAfterRecord(op.table, newRow.id);
      if (!op.oldValue) {
        yield* insertChangeFromInsert({
          tableDef: op.table,
          row: newRow,
          clientId,
          nextClock: clock,
        });
        continue;
      }

      yield* insertChangeFromUpdate({
        tableDef: op.table,
        oldRow: op.oldValue as PrimitiveRow,
        newRow,
        clientId,
        nextClock: clock,
      });
    }

    yield* noop();
  });

  syncSubDb.afterDelete(function* (db, table, traits, ops) {
    if (!shouldTrack(table, traits)) {
      return;
    }

    for (const op of ops) {
      const row = op.oldValue as PrimitiveRow;
      yield* insertChangeFromDelete({
        tableDef: op.table,
        row,
        clientId,
        nextClock: yield* clockAfterRecord(op.table, row.id),
      });
    }

    yield* noop();
  });
};
