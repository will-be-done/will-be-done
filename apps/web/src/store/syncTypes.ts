import type { Effect, Scope } from "effect";
import type { Database, DatabaseError } from "./database";
import type { SubscribableDB, TableDefinition } from "@will-be-done/hyperdb";
import type { ChangesetArrayType } from "@will-be-done/slices/common";

export interface SyncConfig {
  dbId: string;
  dbType: "user" | "space";
  persistDBTables: TableDefinition[];
  // Large derived tables read through bounded queries; never held in memory.
  uncachedTables?: TableDefinition[];
  syncableDBTables: TableDefinition[];
  tableNameMap: Record<string, TableDefinition>;
  // Recorded as the creator of new space rows.
  currentUserId?: string;
  // Syncs a space as a guest of its public link, read-only.
  shareToken?: string;
  // Run in the store's scope: work forked there stops with the store.
  beforeInit?: Effect.Effect<void, DatabaseError, Database | Scope.Scope>;
  afterInit: Effect.Effect<void, DatabaseError, Database | Scope.Scope>;
  // Loaded into memory after the first page has read what it shows. Cross-tab
  // merges and the sync loop start only once it has finished.
  deferredPreload?: Parameters<SubscribableDB["preloadTables"]>[0];
  // Keeps `changes` in storage; a record loads together with its row.
  changesInStorage?: boolean;
  disableSync?: boolean;
}

export type ChangePersistedEvent = {
  changeset: ChangesetArrayType;
};
