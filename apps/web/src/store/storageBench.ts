import {
  asyncDispatch,
  createAction,
  createSelector,
  DB,
  defineTable,
  execAsync,
  selectAsync,
  selectFrom,
  upsert,
  v,
  type ExtractSchema,
} from "@will-be-done/hyperdb";
import { openIndexedDBDriver } from "@will-be-done/hyperdb/drivers/idb";
import { AsyncSqlDriver } from "@will-be-done/hyperdb/drivers/sqlite";
import { openNativeSqliteDB } from "./nativeSqliteDriver";

// Compares IndexedDB with the iOS app's native SQLite on the operations the
// app runs: a sync download, an edit's flush, the startup preload, and the
// reads of a page. Run from the app with window.__storageBench().

const benchTasks = defineTable("bench_tasks", {
  id: v.string(),
  projectSectionId: v.string(),
  orderToken: v.string(),
  title: v.string(),
  content: v.string(),
  state: v.string(),
  createdAt: v.number(),
  lastToggledAt: v.number(),
})
  .index("byIds", ["id"])
  .index("bySectionOrder", ["projectSectionId", "orderToken"])
  .index("byStateCreated", ["state", "createdAt"]);

type BenchTask = ExtractSchema<typeof benchTasks>;

const action = createAction();
const selector = createSelector();

const putTasks = action({
  name: "benchPutTasks",
  args: { tasks: v.pass<BenchTask[]>() },
  handler: function* ({ tasks }) {
    yield* upsert(benchTasks, tasks);
  },
});

const allTasks = selector({
  name: "benchAllTasks",
  args: {},
  handler: function* () {
    return yield* selectFrom(benchTasks, "byIds");
  },
});

const taskById = selector({
  name: "benchTaskById",
  args: { id: v.string() },
  handler: function* ({ id }) {
    return yield* selectFrom(benchTasks, "byId")
      .where((q) => q.eq("id", id))
      .first();
  },
});

const sectionPage = selector({
  name: "benchSectionPage",
  args: { sectionId: v.string() },
  handler: function* ({ sectionId }) {
    return yield* selectFrom(benchTasks, "bySectionOrder")
      .where((q) => q.eq("projectSectionId", sectionId))
      .limit(20);
  },
});

const words =
  "plan ship review call write email draft fix meet buy read check update test design".split(
    " ",
  );
const text = (seed: number, count: number) =>
  Array.from(
    { length: count },
    (_, i) => words[(seed * 7 + i * 13) % words.length],
  ).join(" ");

const makeTask = (i: number, round = 0): BenchTask => ({
  id: `task-${String(i).padStart(6, "0")}`,
  projectSectionId: `section-${i % 50}`,
  orderToken: `a${String(i).padStart(6, "0")}`,
  title: `${text(i + round, 6)} ${round}`,
  content: text(i, 50),
  state: i % 3 === 0 ? "done" : "todo",
  createdAt: 1_700_000_000_000 + i * 1000,
  lastToggledAt: 1_700_000_000_000 + i * 1000 + round,
});

type Kind = "indexeddb" | "native-sqlite";

let bridgeCalls = 0;

const time = async <T>(run: () => Promise<T>) => {
  const start = performance.now();
  const result = await run();
  return { ms: Math.round((performance.now() - start) * 10) / 10, result };
};

async function openDriver(kind: Kind, name: string) {
  if (kind === "indexeddb") return openIndexedDBDriver(name);
  const shell = window.mobileShell?.sqlite;
  if (!shell) throw new Error("The app has no native SQLite");
  const sqlite = {
    open: (dbName: string) => shell.open(dbName),
    run: (handle: number, request: string) => {
      bridgeCalls++;
      return shell.run(handle, request);
    },
  };
  return new AsyncSqlDriver(await openNativeSqliteDB(sqlite, name));
}

async function openDB(kind: Kind, name: string) {
  const db = new DB(await openDriver(kind, name));
  await execAsync(db.loadTables([benchTasks]));
  return db;
}

async function freshName(kind: Kind) {
  const shell = window.mobileShell?.sqlite;
  if (kind === "native-sqlite" && shell) {
    // One file, emptied each run.
    const name = "bench-native-sqlite";
    const raw = await openNativeSqliteDB(shell, name);
    await raw.exec(`DROP TABLE IF EXISTS ${benchTasks.tableName}`);
    await raw.exec("DROP TABLE IF EXISTS _hyperdb_schema_metadata");
    return name;
  }
  const name = `bench-${kind}-${Date.now()}`;
  if (kind === "indexeddb") {
    const old = (await indexedDB.databases()).filter((db) =>
      db.name?.startsWith("bench-indexeddb-"),
    );
    await Promise.all(
      old.map(
        (db) =>
          new Promise<void>((resolve) => {
            const request = indexedDB.deleteDatabase(db.name!);
            request.onsuccess =
              request.onerror =
              request.onblocked =
                () => resolve();
          }),
      ),
    );
  }
  return name;
}

async function benchKind(kind: Kind, rows: number) {
  const name = await freshName(kind);
  const results: Record<string, number> = {};

  const opened = await time(() => openDB(kind, name));
  results.openEmpty = opened.ms;
  const db = opened.result;

  const tasks = Array.from({ length: rows }, (_, i) => makeTask(i));
  results[`insert${rows}OneTx`] = (
    await time(() => asyncDispatch(db, putTasks({ tasks })))
  ).ms;

  const edits = 200;
  const callsBefore = bridgeCalls;
  results[`edit${edits}SeqTx`] = (
    await time(async () => {
      for (let i = 0; i < edits; i++) {
        await asyncDispatch(db, putTasks({ tasks: [makeTask(i * 7, 1)] }));
      }
    })
  ).ms;

  if (kind === "native-sqlite") {
    results.bridgeCallsPerEdit = (bridgeCalls - callsBefore) / edits;
  }

  results.reopen = (await time(() => openDB(kind, name))).ms;
  const reopened = await openDB(kind, name);
  const scan = await time(() =>
    selectAsync(reopened, { selector: allTasks, args: {} }),
  );
  if (scan.result.length !== rows) {
    throw new Error(`${kind}: scanned ${scan.result.length} of ${rows} rows`);
  }
  results[`scanAll${rows}`] = scan.ms;

  const lookups = 300;
  results[`byId${lookups}Seq`] = (
    await time(async () => {
      for (let i = 0; i < lookups; i++) {
        await selectAsync(reopened, {
          selector: taskById,
          args: { id: makeTask((i * 37) % rows).id },
        });
      }
    })
  ).ms;

  const pages = 100;
  results[`sectionPage${pages}Seq`] = (
    await time(async () => {
      for (let i = 0; i < pages; i++) {
        await selectAsync(reopened, {
          selector: sectionPage,
          args: { sectionId: `section-${i % 50}` },
        });
      }
    })
  ).ms;

  return results;
}

export async function runStorageBench(rows = 5000, rounds = 2) {
  const runs: Record<Kind, Record<string, number>[]> = {
    indexeddb: [],
    "native-sqlite": [],
  };
  for (let round = 0; round < rounds; round++) {
    for (const kind of ["indexeddb", "native-sqlite"] as const) {
      runs[kind].push(await benchKind(kind, rows));
    }
  }
  return {
    rows,
    rounds,
    userAgent: navigator.userAgent,
    runs,
  };
}
