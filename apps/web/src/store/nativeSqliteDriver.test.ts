import { DatabaseSync } from "node:sqlite";
import {
  asyncDispatch,
  createAction,
  createSelector,
  DB,
  defineTable,
  DuplicateIdError,
  execAsync,
  insert,
  selectAsync,
  selectFrom,
  v,
} from "@will-be-done/hyperdb";
import { AsyncSqlDriver } from "@will-be-done/hyperdb/drivers/sqlite";
import type { MobileShellSQLite } from "@will-be-done/slices/mobile";
import { describe, expect, it } from "vitest";
import { openNativeSqliteDB } from "./nativeSqliteDriver";

// The contract NativeSQLite.swift implements: run `before`, then `sql` with
// `params`, answer with the rows as JSON, embedding `json` columns as is.
const fakeShell = () => {
  const dbs = new Map<number, DatabaseSync>();
  const shell = {
    calls: 0,
    open: () => {
      dbs.set(dbs.size + 1, new DatabaseSync(":memory:"));
      return Promise.resolve(dbs.size);
    },
    run: (handle: number, request: string) => {
      shell.calls++;
      const db = dbs.get(handle)!;
      const { before, sql, params, json } = JSON.parse(request) as {
        before: string[];
        sql: string;
        params: (string | number | null | { $b: string })[];
        json: number[];
      };
      const bound = params.map((value) =>
        value !== null && typeof value === "object"
          ? Buffer.from(value.$b, "base64")
          : value,
      );
      try {
        for (const statement of before) db.exec(statement);
        const statement = db.prepare(sql);
        const rows = statement.columns().length
          ? statement
              .all(...bound)
              .map((row) =>
                Object.values(row).map((value, i): unknown =>
                  value instanceof Uint8Array
                    ? { $b: Buffer.from(value).toString("base64") }
                    : json.includes(i)
                      ? JSON.parse(String(value))
                      : value,
                ),
              )
          : (statement.run(...bound), []);
        return Promise.resolve(JSON.stringify(rows));
      } catch (error) {
        return Promise.reject(new Error((error as Error).message));
      }
    },
  } satisfies MobileShellSQLite & { calls: number };
  return shell;
};

const items = defineTable("items", {
  id: v.string(),
  title: v.string(),
}).index("byIds", ["id"]);

const action = createAction();
const addItems = action({
  name: "addItems",
  args: { rows: v.pass<{ id: string; title: string }[]>() },
  handler: function* ({ rows }) {
    yield* insert(items, rows);
  },
});
const allItems = createSelector()({
  name: "allItems",
  args: {},
  handler: function* () {
    return yield* selectFrom(items, "byIds");
  },
});

const openDB = async () => {
  const shell = fakeShell();
  const db = new DB(
    new AsyncSqlDriver(await openNativeSqliteDB(shell, "space-1")),
  );
  await execAsync(db.loadTables([items]));
  return { db, shell };
};

describe("native SQLite driver", () => {
  it("rolls back a failed write and keeps working", async () => {
    const { db } = await openDB();
    await asyncDispatch(db, addItems({ rows: [{ id: "a", title: "A" }] }));

    await expect(
      asyncDispatch(
        db,
        addItems({
          rows: [
            { id: "b", title: "B" },
            { id: "a", title: "again" },
          ],
        }),
      ),
    ).rejects.toBeInstanceOf(DuplicateIdError);
    await asyncDispatch(db, addItems({ rows: [{ id: "c", title: "C" }] }));

    const rows = await selectAsync(db, { selector: allItems, args: {} });
    expect(rows.map((row) => [row.id, row.title])).toEqual([
      ["a", "A"],
      ["c", "C"],
    ]);
  });

  it("sends a one-row write in three bridge calls", async () => {
    const { db, shell } = await openDB();
    const before = shell.calls;
    await asyncDispatch(db, addItems({ rows: [{ id: "a", title: "A" }] }));
    expect(shell.calls - before).toBeLessThanOrEqual(3);
  });
});
