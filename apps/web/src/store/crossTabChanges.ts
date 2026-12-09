import { selectFrom, upsert, v } from "@will-be-done/hyperdb";
import {
  changesTable,
  mergeChanges,
  observedChangeClocks,
  type Change,
  type HlcClock,
} from "@will-be-done/slices/common";
import { mergeSpaceChanges } from "@will-be-done/slices/space";
import { Effect, type Scope } from "effect";
import { TabChannels } from "@/services/browser";
import { action } from "./builders";
import type { ChangeRecords } from "./changeRecords";
import { Database, DatabaseError } from "./database";
import type { ChangePersistedEvent, SyncConfig } from "./syncTypes";
import { syncChannelName } from "./syncCompatibility";

type CreateCrossTabChangesArgs = {
  clientId: string;
  syncConfig: SyncConfig;
  nextClock: HlcClock;
  ready: Effect.Effect<void>;
  onApplied: () => void;
  changeRecords?: ChangeRecords;
  isLeader?: () => boolean;
};

// The leader uploads `changes` by its `updatedAt` cursor. A sender's record,
// or this merge's, can be stamped below a cursor the leader froze meanwhile, so
// the leader restamps them. The clock is taken inside the write, after any
// freeze observed its cursor.
const restampReceivedChanges = action({
  name: "restampReceivedChanges",
  args: {
    received: v.pass<readonly Pick<Change, "id" | "updatedAt">[]>(),
    mergedAt: v.string(),
    nextClock: v.pass<() => string>(),
  },
  handler: function* ({ received, mergedAt, nextClock }) {
    if (received.length === 0) return;
    const receivedAt = new Map(received.map((c) => [c.id, c.updatedAt]));
    const left = (
      (yield* selectFrom(changesTable, "byId").where((q) =>
        [...receivedAt.keys()].map((id) => q.eq("id", id)),
      )) as Change[]
    ).filter(
      (current) =>
        current.updatedAt === receivedAt.get(current.id) ||
        current.updatedAt === mergedAt,
    );
    if (left.length === 0) return;
    const updatedAt = nextClock();
    yield* upsert(
      changesTable,
      left.map((current) => ({ ...current, updatedAt })),
    );
  },
});

export type CrossTabChanges = {
  readonly applyChanges: (
    data: ChangePersistedEvent,
  ) => Effect.Effect<void, DatabaseError>;
  readonly postChanges: (data: ChangePersistedEvent) => void;
};

// Closing the scope stops listening for other tabs' changes.
export const makeCrossTabChanges = ({
  clientId,
  syncConfig,
  nextClock,
  ready,
  onApplied,
  changeRecords,
  isLeader,
}: CreateCrossTabChangesArgs): Effect.Effect<
  CrossTabChanges,
  never,
  TabChannels | Database | Scope.Scope
> =>
  Effect.gen(function* () {
    const database = yield* Database;
    const channel = yield* (yield* TabChannels).channel<ChangePersistedEvent>(
      syncChannelName("changes", clientId),
    );
    const mergeIncoming = (data: ChangePersistedEvent) =>
      Effect.gen(function* () {
        yield* ready;
        const received = data.changeset.flatMap(({ data }) =>
          data.map(({ change }) => change),
        );
        nextClock.observe(received.flatMap(observedChangeClocks));
        if (changeRecords) {
          // Storage already holds the sender's pair; the merge then sees no
          // difference and the cached row is replaced from storage.
          yield* Effect.tryPromise({
            try: () => changeRecords.loadPairs(received),
            catch: (cause) => new DatabaseError({ cause }),
          });
        }
        const mergeArgs = {
          input: data.changeset,
          nextClock: nextClock(),
          clientId,
          registeredSyncableTableNameMap: syncConfig.tableNameMap,
        };
        const merge =
          syncConfig.dbType === "space" ? mergeSpaceChanges : mergeChanges;
        yield* database.dispatch<unknown>(merge(mergeArgs), {
          skipSync: true,
          fromOtherTab: true,
        });
        if (changeRecords && isLeader?.()) {
          yield* database.dispatch(
            restampReceivedChanges({
              received,
              mergedAt: mergeArgs.nextClock,
              nextClock: () => nextClock(),
            }),
            { skipSync: true, fromOtherTab: true },
          );
        }
        yield* database.waitForPersistence;
        // A status-channel wake-up can finish before this asynchronous merge.
        // Wake again only once the incoming changes are visible to sync reads.
        onApplied();
      });

    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    yield* channel.listen((data) => {
      runFork(
        mergeIncoming(data).pipe(
          Effect.catchCause((cause) =>
            Effect.logError("Cross-tab merge failed", cause),
          ),
        ),
      );
    });

    return {
      applyChanges: mergeIncoming,
      postChanges: (data) => channel.post(data),
    };
  });
