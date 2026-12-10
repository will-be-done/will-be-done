import {
  noop,
  type HyperDB,
  type SubscribableDB,
  type TableDefinition,
} from "@will-be-done/hyperdb";
import {
  spaceRoleOf,
  type Space,
  type SpaceRole,
} from "@will-be-done/slices/user";

// Spaces the signed-in user may only view. The server rejects their uploads
// too; refusing the write here keeps local state from drifting from it.
const readOnlySpaces = new Set<string>();

export class ReadOnlySpaceError extends Error {
  constructor() {
    super("You have view-only access to this space");
    this.name = "ReadOnlySpaceError";
  }
}

// A space missing from the local list was joined elsewhere and has not synced
// yet; it stays view-only until its row brings the real role.
export const listedSpaceRole = (
  space: Pick<Space, "role"> | undefined,
): SpaceRole => (space ? spaceRoleOf(space) : "viewer");

export const isSpaceReadOnly = (spaceId: string) => readOnlySpaces.has(spaceId);

export function setSpaceReadOnly(spaceId: string, readOnly: boolean) {
  if (readOnly) readOnlySpaces.add(spaceId);
  else readOnlySpaces.delete(spaceId);
}

const blockedListeners = new Set<(error: ReadOnlySpaceError) => void>();

// Lets the UI tell the user why an edit did nothing.
export function onReadOnlyWriteBlocked(
  listener: (error: ReadOnlySpaceError) => void,
) {
  blockedListeners.add(listener);
  return () => {
    blockedListeners.delete(listener);
  };
}

// Writes applied from the server or other tabs carry `skip-sync` and pass.
export function installReadOnlyGuard(
  db: SubscribableDB,
  spaceId: string,
  syncableTables: TableDefinition[],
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
      for (const listener of blockedListeners) listener(error);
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
