import { describe, expect, it } from "vitest";
import {
  DB,
  execSync,
  insert,
  selectSync,
  syncDispatch,
  createAction,
  createSelector,
  selectFrom,
  v,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { dbIdTrait } from "../traits";
import { backfillSpaceCreators } from "./creatorBackfill";
import { registeredSpaceSyncableTables } from "./syncMap";
import { projectsTable, spaceMigrationsTable, type Project } from "./tables";

const project = (id: string, createdBy?: string): Project => ({
  type: "project",
  id,
  title: id,
  icon: "",
  isInbox: false,
  orderToken: id,
  createdAt: 0,
  ...(createdBy ? { createdBy } : {}),
});

const insertProjects = createAction()({
  name: "insertProjects",
  args: { projects: v.pass<Project[]>() },
  handler: function* ({ projects }) {
    yield* insert(projectsTable, projects);
  },
});

const creators = createSelector()({
  name: "creators",
  args: {},
  handler: function* () {
    return (yield* selectFrom(projectsTable, "byIds")).map((row) => [
      row.id,
      row.createdBy,
    ]);
  },
});

describe("creator backfill", () => {
  it("gives the owner every row that has no creator, once", async () => {
    const db = new DB(new BptreeInmemDriver(), {
      traits: [dbIdTrait("space", "a0000000-0000-4000-8000-000000000001")],
    });
    execSync(
      db.loadTables([...registeredSpaceSyncableTables, spaceMigrationsTable]),
    );
    syncDispatch(
      db,
      insertProjects({
        projects: [project("a"), project("b", "member"), project("c")],
      }),
    );

    // A batch smaller than the table walks it in pages.
    await backfillSpaceCreators(db, "owner", 2);
    expect(selectSync(db, { selector: creators, args: {} })).toEqual([
      ["a", "owner"],
      ["b", "member"],
      ["c", "owner"],
    ]);

    // Rows without a creator after the migration, such as server merges,
    // are left alone.
    syncDispatch(db, insertProjects({ projects: [project("d")] }));
    await backfillSpaceCreators(db, "owner");
    expect(selectSync(db, { selector: creators, args: {} })[3]).toEqual([
      "d",
      undefined,
    ]);
  });
});
