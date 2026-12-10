import { describe, expect, test } from "vitest";
import {
  asyncDispatch,
  createAction,
  DB,
  defineTable,
  execAsync,
  insert,
  selectAsync,
  createSelector,
  selectFrom,
  SubscribableDB,
  v,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import {
  installReadOnlyGuard,
  onReadOnlyWriteBlocked,
  ReadOnlySpaceError,
  setSpaceReadOnly,
} from "./spaceAccess";

const synced = defineTable("synced", { id: v.string() }).index("byIds", ["id"]);
const derived = defineTable("derived", { id: v.string() }).index("byIds", [
  "id",
]);

const add = createAction()({
  name: "add",
  args: { id: v.string() },
  handler: function* ({ id }) {
    yield* insert(derived, [{ id }]);
    yield* insert(synced, [{ id }]);
  },
});

const ids = createSelector()({
  name: "ids",
  args: {},
  handler: function* () {
    return {
      synced: (yield* selectFrom(synced, "byIds")).map((row) => row.id),
      derived: (yield* selectFrom(derived, "byIds")).map((row) => row.id),
    };
  },
});

describe("read-only space guard", () => {
  test("refuses local edits to synced tables but applies synced changes", async () => {
    const db = new SubscribableDB(new DB(new BptreeInmemDriver()));
    await execAsync(db.loadTables([synced, derived]));
    const blocked: ReadOnlySpaceError[] = [];
    installReadOnlyGuard(db, "space-1", [synced]);
    const unsubscribe = onReadOnlyWriteBlocked((error) => blocked.push(error));

    setSpaceReadOnly("space-1", true);
    await expect(asyncDispatch(db, add({ id: "local" }))).rejects.toThrow(
      ReadOnlySpaceError,
    );
    await asyncDispatch(
      db.withTraits({ type: "skip-sync" }),
      add({ id: "from-server" }),
    );
    expect(blocked).toHaveLength(1);
    // The refused transaction leaves nothing behind, not even derived rows.
    expect(await selectAsync(db, { selector: ids, args: {} })).toEqual({
      synced: ["from-server"],
      derived: ["from-server"],
    });

    unsubscribe();
    setSpaceReadOnly("space-1", false);
    await asyncDispatch(db, add({ id: "after-promotion" }));
    expect(
      (await selectAsync(db, { selector: ids, args: {} })).synced,
    ).toContain("after-promotion");
  });
});
