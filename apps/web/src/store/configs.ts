import { changesTable, syncStateTable } from "@will-be-done/slices/common";
import {
  attachmentsTable,
  checklistItemsTable,
  commentsTable,
  itemAttachmentsTable,
  mindmapNodesTable,
  createInboxIfNotExists,
  dailyListsTable,
  generateTasksFromTemplates,
  installProjectTaskStatsHooks,
  installSearchQueueHooks,
  loadSpaceBackup,
  migrateProjectSectionTaskStats,
  migrateScheduledTodoTasks,
  migrateDailyTaskCounts,
  migratePresetBackgroundFiles,
  projectSectionsTable,
  projectSectionTaskStatsTable,
  projectsTable,
  projectFoldersTable,
  notesTable,
  purgeExpiredTrash,
  registeredSpaceSyncableTableNameMap,
  registeredSpaceSyncableTables,
  scheduledTodoTasksTable,
  dailyTaskCountsTable,
  searchIndexTables,
  searchQueueTable,
  spaceMigrationsTable,
  stashEntriesTable,
  dailyEntriesTable,
  taskTemplatesTable,
  tasksTable,
  trashedTasksTable,
} from "@will-be-done/slices/space";
import {
  registeredUserSyncableTableNameMap,
  registeredUserSyncableTables,
  spacesTable,
} from "@will-be-done/slices/user";
import type { SpaceAccess, SyncConfig } from "./syncTypes";
import { requestDefaultBackgrounds } from "@/components/Background/defaultBackgrounds";
import {
  demoGeneration,
  generateDemoBackup,
  isDemoStale,
  markDemoGenerated,
} from "@/lib/demoData";
import { Clock, Effect } from "effect";
import {
  clientSyncDownloadChunksTable,
  clientSyncDownloadSessionsTable,
  clientSyncUploadChunksTable,
  clientSyncUploadSessionsTable,
  clientSyncV4Tables,
} from "./syncV4Tables";
import { Database } from "./database";
import { scheduleMaintenance } from "./maintenance";
import { installUndo } from "./undo";
import { installReadOnlyGuard, isSpaceReadOnly } from "./spaceAccess";
import { startSearchIndexer } from "./searchIndexer";

// Background upkeep is not the user's edit, so it stays out of undo history.
// A viewer's copy is kept up to date by the members who can edit it.
const runSpaceMaintenance = (dbId: string) =>
  Effect.gen(function* () {
    if (isSpaceReadOnly(dbId)) return;
    const database = yield* Database;
    const now = yield* Clock.currentTimeMillis;
    yield* database.dispatchWithoutUndo([
      generateTasksFromTemplates({ toDate: now }),
      purgeExpiredTrash({ now }),
    ]);
  });

const installSpaceHooks = (dbId: string) =>
  Effect.gen(function* () {
    const database = yield* Database;
    installProjectTaskStatsHooks(database.hyperDB);
    installSearchQueueHooks(database.hyperDB);
    installReadOnlyGuard(database.hyperDB, dbId, registeredSpaceSyncableTables);
    // Resident before the first write, so queueing never reads storage.
    // Folders are few, so the sidebar tree never waits on storage for them. The
    // deferred preload still reloads them with the other domain tables.
    yield* database.preload([
      { table: searchQueueTable, scanIndex: "byIds" },
      { table: projectFoldersTable, scanIndex: "byIds" },
    ]);
    yield* startSearchIndexer;
  });

export const demoDbId = "e89b6c8f-1d6c-4bf4-9d27-478339773fc9";
export const spaceDbType = "space";

// Rows read per lock hold while the preload runs behind the first page.
const pageSize = 500;

// Sync reads its transfer tables inside transactions, and a storage read there
// holds the write lock that user actions wait on. Preloaded, the chunks a
// session stages are read back from memory. They are deleted once applied or
// sent, so only an interrupted transfer's chunks load at startup.
const syncTransferPreloads = [
  { table: clientSyncUploadSessionsTable, scanIndex: "byCreatedAtId" },
  { table: clientSyncUploadChunksTable, scanIndex: "byUploadSequence" },
  { table: clientSyncDownloadSessionsTable, scanIndex: "byCreatedAtId" },
  { table: clientSyncDownloadChunksTable, scanIndex: "byDownloadSequence" },
] as const;

// Mindmap and comments tables stay out; they load on demand when a mindmap or
// an item's comments are opened.
const spacePreloadedTables = [
  { table: tasksTable, scanIndex: "byIds", pageSize },
  { table: taskTemplatesTable, scanIndex: "byIds", pageSize },
  { table: notesTable, scanIndex: "byIds", pageSize },
  { table: trashedTasksTable, scanIndex: "byIds", pageSize },
  { table: dailyListsTable, scanIndex: "byIds", pageSize },
  { table: dailyEntriesTable, scanIndex: "byIds", pageSize },
  { table: projectsTable, scanIndex: "byIds", pageSize },
  { table: projectFoldersTable, scanIndex: "byIds", pageSize },
  { table: projectSectionsTable, scanIndex: "byIds", pageSize },
  { table: stashEntriesTable, scanIndex: "byIds", pageSize },
  { table: projectSectionTaskStatsTable, scanIndex: "byIds", pageSize },
  { table: scheduledTodoTasksTable, scanIndex: "byIds", pageSize },
  { table: dailyTaskCountsTable, scanIndex: "byIds", pageSize },
  { table: checklistItemsTable, scanIndex: "byIds", pageSize },
  { table: itemAttachmentsTable, scanIndex: "byIds", pageSize },
  { table: attachmentsTable, scanIndex: "byIds", pageSize },
  ...syncTransferPreloads,
] as const;

export const spaceDBConfig = (dbId: string, access?: SpaceAccess) => {
  return {
    dbId,
    dbType: spaceDbType,
    ...(access ? { access } : {}),
    persistDBTables: [
      ...registeredSpaceSyncableTables,
      projectSectionTaskStatsTable,
      scheduledTodoTasksTable,
      dailyTaskCountsTable,
      ...searchIndexTables,
      searchQueueTable,
      spaceMigrationsTable,
      changesTable,
      syncStateTable,
      ...clientSyncV4Tables,
    ],
    uncachedTables: searchIndexTables,
    syncableDBTables: registeredSpaceSyncableTables,
    tableNameMap: registeredSpaceSyncableTableNameMap,
    beforeInit: installSpaceHooks(dbId),
    deferredPreload: spacePreloadedTables,
    // Deleting or converting an item looks up its mindmap nodes and comments,
    // which most items have none of.
    deferredIndexKeys: [
      { table: mindmapNodesTable, indexes: ["byTaskId", "byNoteId"] },
      { table: commentsTable, indexes: ["byParentCreatedAt"] },
    ],
    changesInStorage: true,
    afterInit: Effect.gen(function* () {
      const database = yield* Database;
      // A viewer receives the inbox its owner created.
      if (!isSpaceReadOnly(dbId))
        yield* database.dispatch(createInboxIfNotExists({}));
      yield* database.dispatch(migrateProjectSectionTaskStats({}));
      yield* database.dispatch(migrateScheduledTodoTasks({}));
      yield* database.dispatch(migrateDailyTaskCounts({}));
      // The server migrates a viewer's copy.
      if (!isSpaceReadOnly(dbId))
        yield* database.dispatch(migratePresetBackgroundFiles({}));
      installUndo(database.hyperDB);
      // Delayed so the first maintenance run does not slow down loading.
      yield* scheduleMaintenance(runSpaceMaintenance(dbId), "2 seconds");
    }),
  } satisfies SyncConfig;
};

export const demoSpaceDBConfig = () => {
  return {
    ...spaceDBConfig(demoDbId),
    disableSync: true,
    beforeInit: installSpaceHooks(demoDbId),
    afterInit: Effect.gen(function* () {
      const database = yield* Database;
      yield* database.dispatch(createInboxIfNotExists({}));
      const generation = yield* database.select({
        selector: demoGeneration,
        args: {},
      });
      const now = yield* Clock.currentTimeMillis;
      if (isDemoStale(generation?.appliedAt, now)) {
        yield* database.dispatch(
          loadSpaceBackup({ backup: generateDemoBackup() }),
        );
        yield* database.dispatch(markDemoGenerated({ at: now }));
        requestDefaultBackgrounds(demoDbId);
      }
      yield* database.dispatch(migrateProjectSectionTaskStats({}));
      yield* database.dispatch(migrateScheduledTodoTasks({}));
      yield* database.dispatch(migrateDailyTaskCounts({}));
      yield* database.dispatch(migratePresetBackgroundFiles({}));
      installUndo(database.hyperDB);
      yield* scheduleMaintenance(runSpaceMaintenance(demoDbId), 0);
    }),
  } satisfies SyncConfig;
};

export const userDBConfig = (dbId: string) => {
  return {
    dbId,
    dbType: "user",
    persistDBTables: [
      ...registeredUserSyncableTables,
      changesTable,
      syncStateTable,
      ...clientSyncV4Tables,
    ],
    syncableDBTables: registeredUserSyncableTables,
    tableNameMap: registeredUserSyncableTableNameMap,
    afterInit: Effect.gen(function* () {
      yield* (yield* Database).preload([
        { table: changesTable, scanIndex: "byUpdatedAtId" },
        { table: spacesTable, scanIndex: "byIds" },
        ...syncTransferPreloads,
      ]);
    }),
  } satisfies SyncConfig;
};
