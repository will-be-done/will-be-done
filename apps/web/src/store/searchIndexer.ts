import { HybridDB, type HyperDB } from "@will-be-done/hyperdb";
import { drainSearchQueue, searchQueueTable } from "@will-be-done/slices/space";
import { Effect, Schedule, Semaphore, type Scope } from "effect";
import { Database, DatabaseError } from "./database";

const listenersByDB = new WeakMap<HyperDB, Set<() => void>>();

// The indexer writes to storage under the HybridDB, which selectors do not
// observe, so search results re-run through this instead.
export const onSearchIndexed = (db: HyperDB, listener: () => void) => {
  const listeners = listenersByDB.get(db) ?? new Set();
  listenersByDB.set(db, listeners);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

// Indexes the items writes queued, after those writes (docs/search.md).
export const startSearchIndexer: Effect.Effect<
  void,
  never,
  Database | Scope.Scope
> = Effect.gen(function* () {
  const { hyperDB } = yield* Database;
  const hybrid = hyperDB.db;
  if (!(hybrid instanceof HybridDB)) {
    return yield* Effect.die(new Error("Search indexing needs a HybridDB"));
  }
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const lock = Semaphore.makeUnsafe(1);
  let waiting = false;

  const drain = Effect.sync(() => {
    waiting = false;
  }).pipe(
    Effect.andThen(
      Effect.tryPromise({
        try: () => drainSearchQueue(hyperDB, hybrid.primary),
        catch: (cause) => new DatabaseError({ cause }),
      }).pipe(
        Effect.tapCause((cause) =>
          Effect.logError("Search indexing failed, retrying", cause),
        ),
        // Queued entries would otherwise wait for the next edit or reload.
        Effect.retry({
          schedule: Schedule.min([
            Schedule.exponential("1 second"),
            Schedule.spaced("30 seconds"),
          ]),
        }),
      ),
    ),
    Effect.tap((indexed) =>
      Effect.sync(() => {
        if (!indexed) return;
        for (const listener of listenersByDB.get(hyperDB) ?? []) listener();
      }),
    ),
    lock.withPermits(1),
  );
  // One drain waits behind the running one; it picks up everything queued.
  const wake = () => {
    if (waiting) return;
    waiting = true;
    runFork(drain);
  };

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      hyperDB.subscribe((ops) => {
        if (
          ops.some(
            (op) => op.table === searchQueueTable && op.type !== "delete",
          )
        ) {
          wake();
        }
      }),
    ),
    (unsubscribe) => Effect.sync(unsubscribe),
  );
  // Entries left by a tab that closed before draining them.
  wake();
});
