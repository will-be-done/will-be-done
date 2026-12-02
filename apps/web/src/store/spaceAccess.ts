import {
  noop,
  type HyperDB,
  type SubscribableDB,
  type TableDefinition,
} from "@will-be-done/hyperdb";

// Spaces the signed-in user may only view. The server rejects their uploads
// too; refusing the write here keeps local state from drifting from it.
const readOnlySpaces = new Set<string>();

export class ReadOnlySpaceError extends Error {
  constructor() {
    super("You have view-only access to this space");
    this.name = "ReadOnlySpaceError";
  }
}

export const isSpaceReadOnly = (spaceId: string) => readOnlySpaces.has(spaceId);

export function setSpaceReadOnly(spaceId: string, readOnly: boolean) {
  if (readOnly) readOnlySpaces.add(spaceId);
  else readOnlySpaces.delete(spaceId);
}

// Writes applied from the server or other tabs carry `skip-sync` and pass.
export function installReadOnlyGuard(
  db: SubscribableDB,
  spaceId: string,
  syncableTables: TableDefinition[],
  onBlocked: (error: ReadOnlySpaceError) => void = () => {},
) {
  const syncable = new Set(syncableTables);
  const guard = function* (
    _db: unknown,
    table: TableDefinition,
    traits: { type: string }[],
  ) {
    if (
      readOnlySpaces.has(spaceId) &&
      syncable.has(table) &&
      !traits.some((trait) => trait.type === "skip-sync")
    ) {
      const error = new ReadOnlySpaceError();
      onBlocked(error);
      throw error;
    }
    yield* noop();
  };
  db.afterInsert(guard);
  db.afterUpsert(guard);
  db.afterDelete(guard);
}

// Views create some rows on demand, such as empty daily lists, under
// deterministic IDs. A viewer keeps them local; synced copies replace them.
export const onDemandWriteTarget = <T extends HyperDB>(
  db: T,
  spaceId: string,
) => (isSpaceReadOnly(spaceId) ? db.withTraits({ type: "skip-sync" }) : db);
