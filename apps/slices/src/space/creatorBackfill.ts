import {
  asyncDispatch,
  selectAsync,
  selectFrom,
  upsert,
  v,
  type HyperDB,
} from "@will-be-done/hyperdb";
import { action, selector } from "../builders";
import {
  attachmentsTable,
  checklistItemsTable,
  mindmapNodesTable,
  mindmapsTable,
  notesTable,
  projectSectionsTable,
  projectsTable,
  spaceMigrationsTable,
  taskTemplatesTable,
  tasksTable,
} from "./tables";

const creatorBackfillMigrationId = "creator-backfill-v1";

const creatorTables = [
  projectsTable,
  projectSectionsTable,
  tasksTable,
  taskTemplatesTable,
  notesTable,
  checklistItemsTable,
  mindmapsTable,
  mindmapNodesTable,
  attachmentsTable,
];
type CreatorTable = (typeof creatorTables)[number];
const creatorTableByName = new Map<string, CreatorTable>(
  creatorTables.map((table) => [table.tableName, table]),
);

const backfillCreatorsBatch = action({
  name: "backfillCreatorsBatch",
  args: {
    tableName: v.string(),
    afterId: v.string(),
    ownerId: v.string(),
    limit: v.number(),
  },
  handler: function* ({ tableName, afterId, ownerId, limit }) {
    const table = creatorTableByName.get(tableName)!;
    const rows = (yield* selectFrom(table as typeof tasksTable, "byIds")
      .where((q) => q.gt("id", afterId))
      .limit(limit)) as { id: string; createdBy?: string }[];
    const missing = rows.filter((row) => row.createdBy === undefined);
    if (missing.length)
      yield* upsert(
        table as typeof tasksTable,
        missing.map((row) => ({ ...row, createdBy: ownerId })) as never,
      );
    return rows.length === limit ? rows[rows.length - 1]!.id : null;
  },
});

const creatorBackfillMigration = selector({
  name: "creatorBackfillMigration",
  args: {},
  handler: function* () {
    return yield* selectFrom(spaceMigrationsTable, "byId")
      .where((q) => q.eq("id", creatorBackfillMigrationId))
      .firstOr(null);
  },
});

const markCreatorsBackfilled = action({
  name: "markCreatorsBackfilled",
  args: {},
  handler: function* () {
    yield* upsert(spaceMigrationsTable, [
      { id: creatorBackfillMigrationId, appliedAt: Date.now() },
    ]);
  },
});

// Before sharing every space had a single user, who created all of its rows.
// Runs once, on the server, so each row is backfilled by one writer and syncs
// to every device like any other edit.
export async function backfillSpaceCreators(
  db: HyperDB,
  ownerId: string,
  batchSize = 500,
) {
  if (await selectAsync(db, { selector: creatorBackfillMigration, args: {} }))
    return;
  for (const table of creatorTables) {
    let afterId: string | null = "";
    while (afterId !== null) {
      afterId = await asyncDispatch(
        db,
        backfillCreatorsBatch({
          tableName: table.tableName,
          afterId,
          ownerId,
          limit: batchSize,
        }),
      );
    }
  }
  await asyncDispatch(db, markCreatorsBackfilled({}));
}
