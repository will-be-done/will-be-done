import type { Effect, Scope } from "effect";
import type { Database, DatabaseError } from "./database";
import type { SubscribableDB, TableDefinition } from "@will-be-done/hyperdb";
import type { ChangesetArrayType } from "@will-be-done/slices/common";

// A member records new rows as theirs. A guest of a public link syncs
// read-only with the link's token, into a local copy of its own: a member's
// copy has rows and sync history a guest's must not share.
export type SpaceAccess =
  | { kind: "member"; userId: string }
  | { kind: "guest"; shareToken: string };

export interface SyncConfig {
  dbId: string;
  dbType: "user" | "space";
  persistDBTables: TableDefinition[];
  // Large derived tables read through bounded queries; never held in memory.
  uncachedTables?: TableDefinition[];
  syncableDBTables: TableDefinition[];
  tableNameMap: Record<string, TableDefinition>;
  access?: SpaceAccess;
  // Run in the store's scope: work forked there stops with the store.
  beforeInit?: Effect.Effect<void, DatabaseError, Database | Scope.Scope>;
  afterInit: Effect.Effect<void, DatabaseError, Database | Scope.Scope>;
  // Loaded into memory after the first page has read what it shows. Cross-tab
  // merges and the sync loop start only once it has finished.
  deferredPreload?: Parameters<SubscribableDB["preloadTables"]>[0];
  // Index keys of tables kept in storage, loaded with the deferred preload, so
  // a lookup that finds nothing there needs no storage read.
  deferredIndexKeys?: Parameters<SubscribableDB["preloadIndexKeys"]>[0];
  // Keeps `changes` in storage; a record loads together with its row.
  changesInStorage?: boolean;
  disableSync?: boolean;
}

export const shareTokenOf = (syncConfig: Pick<SyncConfig, "access">) =>
  syncConfig.access?.kind === "guest"
    ? syncConfig.access.shareToken
    : undefined;

export type ChangePersistedEvent = {
  changeset: ChangesetArrayType;
};
