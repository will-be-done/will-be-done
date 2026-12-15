import { changesTable, syncStateTable } from "@will-be-done/slices/common";
import { DBConfig } from "./db";
import {
  registeredUserSyncableTableNameMap,
  registeredUserSyncableTables,
} from "@will-be-done/slices/user";
import {
  assertUnreachable,
  projectSectionTaskStatsTable,
  registeredSpaceSyncableTableNameMap,
  registeredSpaceSyncableTables,
  scheduledTodoTasksTable,
  dailyTaskCountsTable,
  searchIndexTables,
  spaceMigrationsTable,
} from "@will-be-done/slices/space";
import { serverSyncTables } from "../sync/tables";
import { attachmentSweepMarksTable } from "../attachments/tables";

export const userDBConfig = (dbId: string) => {
  return {
    dbId,
    dbType: "user",
    persistDBTables: [
      ...registeredUserSyncableTables,
      changesTable,
      syncStateTable,
      ...serverSyncTables,
    ],
    tableNameMap: registeredUserSyncableTableNameMap,
    syncTableNamesInDependencyOrder: ["spaces"],
  } satisfies DBConfig;
};

export const spaceDBConfig = (dbId: string) => {
  return {
    dbId,
    dbType: "space",
    persistDBTables: [
      ...registeredSpaceSyncableTables,
      projectSectionTaskStatsTable,
      scheduledTodoTasksTable,
      dailyTaskCountsTable,
      ...searchIndexTables,
      spaceMigrationsTable,
      changesTable,
      syncStateTable,
      ...serverSyncTables,
      attachmentSweepMarksTable,
    ],
    tableNameMap: registeredSpaceSyncableTableNameMap,
    syncTableNamesInDependencyOrder: [
      "project_folders",
      "projects",
      "project_sections",
      "daily_lists",
      "mindmaps",
      "tasks",
      "task_templates",
      "notes",
      "attachments",
      "item_attachments",
      "checklist_items",
      "comments",
      "daily_entries",
      "stash_entries",
      "mindmap_nodes",
      "trashed_tasks",
      "external_calendars",
      "external_events",
      "member_profiles",
      "agent_profiles",
    ],
  } satisfies DBConfig;
};

export const dbConfigByType = (dbType: "user" | "space", dbId: string) => {
  if (dbType === "user") {
    return userDBConfig(dbId);
  } else if (dbType === "space") {
    return spaceDBConfig(dbId);
  } else {
    assertUnreachable(dbType);
  }
};
