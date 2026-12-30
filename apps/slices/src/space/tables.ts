import {
  defineTable,
  ExtractSchema,
  type Infer,
  v,
} from "@will-be-done/hyperdb";
import { undoIgnore } from "@will-be-done/hyperdb/undo";
import { registerSpaceSyncableTable } from "./syncMap";
import { registerRichTextFields } from "../common/changes";
import { isObjectType } from "..";

const itemRichTextFields = [
  { docField: "titleDoc", textField: "title", kind: "title" },
  { docField: "contentDoc", textField: "content", kind: "content" },
] as const satisfies Parameters<typeof registerRichTextFields>[1];

export const taskType = "task";
export const tasksTable = defineTable("tasks", {
  type: v.literal(taskType),
  id: v.string(),
  // The editor undoes rich text itself, and Yjs docs only merge forward, so
  // app undo leaves these fields alone.
  title: v.string().with(undoIgnore()),
  content: v.optional(v.string()).with(undoIgnore()),
  // Base64 Yjs states; once present they own title/content (see richText.ts).
  titleDoc: v.optional(v.string()).with(undoIgnore()),
  contentDoc: v.optional(v.string()).with(undoIgnore()),
  state: v.union(v.literal("todo"), v.literal("done")),
  projectSectionId: v.string(),
  orderToken: v.string(),
  lastToggledAt: v.number(),
  nature: v.optional(
    v.union(v.literal("red"), v.literal("green"), v.literal("unknown")),
  ),
  createdAt: v.number(),
  templateId: v.union(v.string(), v.null()),
  templateDate: v.union(v.number(), v.null()),
  // Estimated length in whole minutes; null or absent when unknown.
  durationMinutes: v.optional(v.union(v.number(), v.null())),
  coverAttachmentId: v
    .optional(v.union(v.string(), v.null()))
    .with(undoIgnore()),
  // Blurred on screen until clicked; absent means false.
  sensitive: v.optional(v.boolean()),
  createdBy: v.optional(v.string()),
  createdByAgent: v.optional(v.string()),
})
  .index("byIds", ["id"])
  .index("byProjectSectionIdOrderStates", [
    "projectSectionId",
    "state",
    "orderToken",
  ])
  .index("byProjectSectionIdStatesToggledAt", [
    "projectSectionId",
    "state",
    "lastToggledAt",
  ])
  .index("byCreatedAtId", ["createdAt", "id"])
  .index("byTemplateId", ["templateId"]);
registerSpaceSyncableTable(tasksTable, taskType);
registerRichTextFields(tasksTable.tableName, itemRichTextFields);

export type Task = ExtractSchema<typeof tasksTable>;
export type TaskNature = Task["nature"];
export const isTask = isObjectType<Task>(taskType);

export const taskTemplateType = "template";
export const taskTemplatesTable = defineTable("task_templates", {
  type: v.literal(taskTemplateType),
  id: v.string(),
  title: v.string().with(undoIgnore()),
  content: v.optional(v.string()).with(undoIgnore()),
  titleDoc: v.optional(v.string()).with(undoIgnore()),
  contentDoc: v.optional(v.string()).with(undoIgnore()),
  orderToken: v.string(),
  repeatRule: v.string(),
  repeatRuleDtStart: v.number(),
  createdAt: v.number(),
  lastGeneratedAt: v.number(),
  projectSectionId: v.string(),
  nature: v.optional(
    v.union(v.literal("red"), v.literal("green"), v.literal("unknown")),
  ),
  // Floating "HH:mm" given to each generated task's DailyEntry.
  time: v.optional(v.union(v.string(), v.null())),
  durationMinutes: v.optional(v.union(v.number(), v.null())),
  coverAttachmentId: v
    .optional(v.union(v.string(), v.null()))
    .with(undoIgnore()),
  // Blurred on screen until clicked; absent means false.
  sensitive: v.optional(v.boolean()),
  createdBy: v.optional(v.string()),
  createdByAgent: v.optional(v.string()),
})
  .index("byIds", ["id"])
  .index("byProjectSectionIdOrderStates", ["projectSectionId", "orderToken"]);
registerSpaceSyncableTable(taskTemplatesTable, taskTemplateType);
registerRichTextFields(taskTemplatesTable.tableName, itemRichTextFields);
export type TaskTemplate = ExtractSchema<typeof taskTemplatesTable>;
export const isTaskTemplate = isObjectType<TaskTemplate>(taskTemplateType);

export const noteType = "note";
export const notesTable = defineTable("notes", {
  type: v.literal(noteType),
  id: v.string(),
  title: v.string().with(undoIgnore()),
  content: v.optional(v.string()).with(undoIgnore()),
  titleDoc: v.optional(v.string()).with(undoIgnore()),
  contentDoc: v.optional(v.string()).with(undoIgnore()),
  projectSectionId: v.string(),
  orderToken: v.string(),
  createdAt: v.number(),
  coverAttachmentId: v
    .optional(v.union(v.string(), v.null()))
    .with(undoIgnore()),
  // Blurred on screen until clicked; absent means false.
  sensitive: v.optional(v.boolean()),
  createdBy: v.optional(v.string()),
  createdByAgent: v.optional(v.string()),
})
  .index("byIds", ["id"])
  .index("byProjectSectionIdOrder", ["projectSectionId", "orderToken"]);
registerSpaceSyncableTable(notesTable, noteType);
registerRichTextFields(notesTable.tableName, itemRichTextFields);
export type Note = ExtractSchema<typeof notesTable>;
export const isNote = isObjectType<Note>(noteType);

// Carries the flag to a row that replaces or is generated from another.
export const keepSensitive = ({ sensitive }: { sensitive?: boolean }) =>
  sensitive ? { sensitive: true } : {};

export const projectType = "project";
export const projectsTable = defineTable("projects", {
  type: v.literal(projectType),
  id: v.string(),
  title: v.string(),
  icon: v.string(),
  // A projectColors key or a "#rrggbb" color; null or absent for none. Kept a
  // plain string so a color added later renders as none on older clients
  // instead of failing.
  color: v.optional(v.union(v.string(), v.null())),
  isInbox: v.boolean(),
  // The parent folder or project in the sidebar tree; null or absent at the
  // root. Optional because rows written before nesting lack it.
  parentId: v.optional(v.union(v.string(), v.null())),
  orderToken: v.string(),
  createdAt: v.number(),
  createdBy: v.optional(v.string()),
  createdByAgent: v.optional(v.string()),
})
  .index("byIds", ["id"])
  .index("byOrderToken", ["orderToken"]);
registerSpaceSyncableTable(projectsTable, projectType);
export type Project = ExtractSchema<typeof projectsTable>;
export const isProject = isObjectType<Project>(projectType);

export const projectFolderType = "projectFolder";
// A sidebar group of projects and folders. It shares one order space with
// projects under the same parent; projectTree repairs cycles on read.
export const projectFoldersTable = defineTable("project_folders", {
  type: v.literal(projectFolderType),
  id: v.string(),
  title: v.string(),
  parentId: v.union(v.string(), v.null()),
  orderToken: v.string(),
  createdAt: v.number(),
})
  .index("byIds", ["id"])
  .index("byOrderToken", ["orderToken"]);
registerSpaceSyncableTable(projectFoldersTable, projectFolderType);
export type ProjectFolder = ExtractSchema<typeof projectFoldersTable>;
export const isProjectFolder = isObjectType<ProjectFolder>(projectFolderType);

export const projectColors = [
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
] as const;
export type ProjectColorPreset = (typeof projectColors)[number];
export const isProjectColorPreset = (
  color: unknown,
): color is ProjectColorPreset =>
  projectColors.includes(color as ProjectColorPreset);
export const customProjectColorPattern = /^#[0-9a-fA-F]{6}$/;
export type ProjectColor = ProjectColorPreset | `#${string}`;
export const isProjectColor = (color: unknown): color is ProjectColor =>
  isProjectColorPreset(color) ||
  (typeof color === "string" && customProjectColorPattern.test(color));

export const dailyListType = "dailyList";
export const dailyListsTable = defineTable("daily_lists", {
  type: v.literal(dailyListType),
  id: v.string(),
  date: v.string(),
})
  .index("byIds", ["id"])
  .index("byDateOrdered", ["date", "id"])
  .index("byDate", ["date"], { type: "uniqhash" });
registerSpaceSyncableTable(dailyListsTable, dailyListType);

export type DailyList = ExtractSchema<typeof dailyListsTable>;
export const isDailyList = isObjectType<DailyList>(dailyListType);

export const dailyEntryType = "dailyEntry";
export const dailyEntriesTable = defineTable("daily_entries", {
  type: v.literal(dailyEntryType),
  id: v.string(),
  taskId: v.string(),
  orderToken: v.string(),
  dailyListId: v.string(),
  createdAt: v.number(),
  // Floating wall-clock "HH:mm" on the DailyList date; null or absent when
  // the task has no time. No timezone: 09:00 stays 09:00 wherever you are.
  time: v.optional(v.union(v.string(), v.null())),
})
  .index("byIds", ["id"])
  .index("byTaskId", ["taskId"], { type: "uniqhash" })
  .index("byDailyListIdTokenOrdered", ["dailyListId", "orderToken"]);
registerSpaceSyncableTable(dailyEntriesTable, dailyEntryType);

export type DailyEntry = ExtractSchema<typeof dailyEntriesTable>;
export const isDailyEntry = isObjectType<DailyEntry>(dailyEntryType);

export const projectSectionType = "projectSection";
export const projectSectionsTable = defineTable("project_sections", {
  type: v.literal(projectSectionType),
  id: v.string(),
  orderToken: v.string(),
  title: v.string(),
  projectId: v.string(),
  createdAt: v.number(),
  createdBy: v.optional(v.string()),
  createdByAgent: v.optional(v.string()),
})
  .index("byIds", ["id"])
  .index("byProjectIdOrderToken", ["projectId", "orderToken"]);
registerSpaceSyncableTable(projectSectionsTable, projectSectionType);

export type ProjectSection = ExtractSchema<typeof projectSectionsTable>;
export const isProjectSection =
  isObjectType<ProjectSection>(projectSectionType);

export const projectSectionTaskStatsTable = defineTable(
  "project_section_task_stats",
  {
    id: v.string(),
    total: v.number(),
    todo: v.number(),
    done: v.number(),
  },
).index("byIds", ["id"]);
export type ProjectSectionTaskStats = ExtractSchema<
  typeof projectSectionTaskStatsTable
>;

export const scheduledTodoTasksTable = defineTable("scheduled_todo_tasks", {
  id: v.string(),
  scheduledAt: v.number(),
  projectSectionId: v.string(),
})
  .index("byIds", ["id"])
  .index("byScheduledAtId", ["scheduledAt", "id"])
  .index("byProjectSectionId", ["projectSectionId"]);
export type ScheduledTodoTask = ExtractSchema<typeof scheduledTodoTasksTable>;

// Todo and done Tasks scheduled on a date, keyed by its "yyyy-MM-dd" so `byIds`
// serves date ranges. Days without Tasks have no row. Derived per replica and
// never synced; a DB that installs installProjectTaskStatsHooks must load it.
export const dailyTaskCountsTable = defineTable("daily_task_counts", {
  id: v.string(),
  todo: v.number(),
  done: v.number(),
}).index("byIds", ["id"]);
export type DailyTaskCounts = ExtractSchema<typeof dailyTaskCountsTable>;

export const spaceMigrationsTable = defineTable("space_migrations", {
  id: v.string(),
  appliedAt: v.number(),
}).index("byIds", ["id"]);
export type SpaceMigration = ExtractSchema<typeof spaceMigrationsTable>;

export const stashEntryType = "stashEntry";
export const stashEntriesTable = defineTable("stash_entries", {
  type: v.literal(stashEntryType),
  id: v.string(),
  taskId: v.string(),
  orderToken: v.string(),
  createdAt: v.number(),
})
  .index("byIds", ["id"])
  .index("byTaskId", ["taskId"], { type: "uniqhash" })
  .index("byTokenOrdered", ["orderToken"]);
registerSpaceSyncableTable(stashEntriesTable, stashEntryType);

export type StashEntry = ExtractSchema<typeof stashEntriesTable>;
export const isStashEntry = isObjectType<StashEntry>(stashEntryType);

export const checklistItemType = "checklistItem";
export const checklistParentType = v.union(
  v.literal(taskType),
  v.literal(taskTemplateType),
);
export const checklistItemsTable = defineTable("checklist_items", {
  type: v.literal(checklistItemType),
  id: v.string(),
  parentId: v.string(),
  parentType: checklistParentType,
  orderToken: v.string(),
  state: v.union(v.literal("todo"), v.literal("done")),
  content: v.string().with(undoIgnore()),
  contentDoc: v.optional(v.string()).with(undoIgnore()),
  createdAt: v.number(),
  checkedAt: v.union(v.number(), v.null()),
  createdBy: v.optional(v.string()),
  createdByAgent: v.optional(v.string()),
})
  .index("byIds", ["id"])
  .index("byParentOrder", ["parentType", "parentId", "orderToken"]);
registerSpaceSyncableTable(checklistItemsTable, checklistItemType);
registerRichTextFields(checklistItemsTable.tableName, [
  { docField: "contentDoc", textField: "content", kind: "title" },
]);

export type ChecklistParentType = Infer<typeof checklistParentType>;
export type ChecklistItem = ExtractSchema<typeof checklistItemsTable>;
export const isChecklistItem = isObjectType<ChecklistItem>(checklistItemType);
export function isChecklistParentType(
  modelType: string,
): modelType is ChecklistParentType {
  return modelType === taskType || modelType === taskTemplateType;
}

export const mindmapType = "mindmap";
// The map's name, plain text; its center topic is the root node.
export const mindmapsTable = defineTable("mindmaps", {
  type: v.literal(mindmapType),
  id: v.string(),
  title: v.string(),
  orderToken: v.string(),
  createdAt: v.number(),
  createdBy: v.optional(v.string()),
  createdByAgent: v.optional(v.string()),
})
  .index("byIds", ["id"])
  .index("byOrderToken", ["orderToken"]);
registerSpaceSyncableTable(mindmapsTable, mindmapType);

export type Mindmap = ExtractSchema<typeof mindmapsTable>;
export const isMindmap = isObjectType<Mindmap>(mindmapType);

export const mindmapNodeType = "mindmapNode";
export const mindmapNodeSide = v.union(v.literal("left"), v.literal("right"));
// Only structure syncs; positions are derived by the client layout. Concurrent
// moves can still leave orphans or cycles, which mindmapTree repairs on read.
export const mindmapNodesTable = defineTable("mindmap_nodes", {
  type: v.literal(mindmapNodeType),
  id: v.string(),
  mindmapId: v.string(),
  // null on a root. The center topic is the root whose ID is the map's, so
  // main branches have the map ID as their parent; other roots float.
  parentId: v.union(v.string(), v.null()),
  // A floating root's center in map coordinates; the center topic sits at
  // the origin. Separate fields, so concurrent drags can mix x and y.
  x: v.optional(v.number()),
  y: v.optional(v.number()),
  orderToken: v.string(),
  // Which side of the root a main branch sits on; ignored on deeper nodes.
  side: mindmapNodeSide,
  // A task or note node shows and edits its Task or Note; a topic node, with
  // neither set, owns its title, description, files and cover. noteId is
  // optional so rows written before notes could join a map stay valid.
  taskId: v.union(v.string(), v.null()),
  noteId: v.optional(v.string()),
  title: v.string().with(undoIgnore()),
  content: v.optional(v.string()).with(undoIgnore()),
  titleDoc: v.optional(v.string()).with(undoIgnore()),
  contentDoc: v.optional(v.string()).with(undoIgnore()),
  coverAttachmentId: v
    .optional(v.union(v.string(), v.null()))
    .with(undoIgnore()),
  // A topic's; task and note nodes follow their item. Absent means false.
  sensitive: v.optional(v.boolean()),
  collapsed: v.boolean(),
  createdAt: v.number(),
  createdBy: v.optional(v.string()),
  createdByAgent: v.optional(v.string()),
})
  .index("byIds", ["id"])
  .index("byMindmapParentOrder", ["mindmapId", "parentId", "orderToken"])
  .index("byTaskId", ["taskId"])
  .index("byNoteId", ["noteId"]);
registerSpaceSyncableTable(mindmapNodesTable, mindmapNodeType);
registerRichTextFields(mindmapNodesTable.tableName, itemRichTextFields);

export type MindmapNode = ExtractSchema<typeof mindmapNodesTable>;
export type MindmapNodeSide = MindmapNode["side"];
export const isMindmapNode = isObjectType<MindmapNode>(mindmapNodeType);

// "comment" is commentType, declared further down.
export const searchDocType = v.union(
  v.literal(taskType),
  v.literal(noteType),
  v.literal(mindmapNodeType),
  v.literal(taskTemplateType),
  v.literal("comment"),
);
// The search index is derived per replica and never synced. Each token row
// is a distinct word of an item with how often it occurs in each field.
export const searchTokensTable = defineTable("search_tokens", {
  id: v.string(),
  token: v.string(),
  docId: v.string(),
  titleCount: v.number(),
  contentCount: v.number(),
})
  .index("byIds", ["id"])
  .index("byToken", ["token", "docId"])
  .index("byDocId", ["docId", "token"]);
export type SearchToken = ExtractSchema<typeof searchTokensTable>;

// Word counts of each indexed item, for BM25's length normalization.
export const searchDocsTable = defineTable("search_docs", {
  id: v.string(),
  docType: searchDocType,
  titleLength: v.number(),
  contentLength: v.number(),
}).index("byIds", ["id"]);
export type SearchDoc = ExtractSchema<typeof searchDocsTable>;
export type SearchDocType = SearchDoc["docType"];

// One row of totals over search_docs, for BM25's averages and document count.
export const searchStatsTable = defineTable("search_stats", {
  id: v.string(),
  docs: v.number(),
  titleLength: v.number(),
  contentLength: v.number(),
}).index("byIds", ["id"]);
export type SearchStats = ExtractSchema<typeof searchStatsTable>;

export const searchIndexTables = [
  searchTokensTable,
  searchDocsTable,
  searchStatsTable,
];

// Items whose index rows are out of date, on runtimes that index after the
// writing transaction. One row per enqueue, so a drain deletes only the entries
// it read and an item queued again meanwhile, by any tab, stays queued.
export const searchQueueTable = defineTable("search_queue", {
  id: v.string(),
  docId: v.string(),
  docType: searchDocType,
}).index("byIds", ["id"]);
export type SearchQueueEntry = ExtractSchema<typeof searchQueueTable>;

export const attachmentType = "attachment";
// A file in the space's library. Its bytes live outside the database: in each
// browser's blob store and in the server's attachment storage, keyed by ID.
export const attachmentsTable = defineTable("attachments", {
  type: v.literal(attachmentType),
  id: v.string(),
  name: v.string(),
  mimeType: v.string(),
  size: v.number(),
  // Hex SHA-256 of the bytes; uploads must match it.
  sha256: v.string(),
  createdAt: v.number(),
  // An image's pixel size, so it can take its space before its bytes load.
  // Images without it get it from the first client that draws them.
  width: v.optional(v.number()),
  height: v.optional(v.number()),
  createdBy: v.optional(v.string()),
  createdByAgent: v.optional(v.string()),
})
  .index("byIds", ["id"])
  .index("byCreatedAtId", ["createdAt", "id"]);
registerSpaceSyncableTable(attachmentsTable, attachmentType);

export type Attachment = ExtractSchema<typeof attachmentsTable>;
export const isAttachment = isObjectType<Attachment>(attachmentType);

export const itemAttachmentType = "itemAttachment";
// The items this version links files to. Mindmap nodes own files only as
// topics.
export const attachmentParentType = v.union(
  v.literal(taskType),
  v.literal(taskTemplateType),
  v.literal(noteType),
  v.literal(mindmapNodeType),
);
// A file shown as the background of a surface, named by `parentId`:
// `<model>:<id>` such as `project:<id>`, or a view name such as `timeline`.
// See docs/attachments.md.
export const attachmentBackgroundType = "background";
export const commentType = "comment";
// Lists an Attachment under an Item. A comment's links are the files its text
// references (see comments.ts). One file can be linked from several
// items, such as a template and the tasks generated from it.
export const itemAttachmentsTable = defineTable("item_attachments", {
  type: v.literal(itemAttachmentType),
  id: v.string(),
  attachmentId: v.string(),
  parentId: v.string(),
  parentType: v.union(
    attachmentParentType,
    v.literal(attachmentBackgroundType),
    v.literal(commentType),
  ),
  orderToken: v.string(),
  createdAt: v.number(),
  // Background links only: how opaque panels over the image are, 0..1; absent
  // for the app's default.
  panelOpacity: v.optional(v.number()),
})
  .index("byIds", ["id"])
  .index("byParentOrder", ["parentType", "parentId", "orderToken"])
  .index("byAttachmentId", ["attachmentId"]);
registerSpaceSyncableTable(itemAttachmentsTable, itemAttachmentType);

export type ItemAttachment = ExtractSchema<typeof itemAttachmentsTable>;
export type AttachmentParentType = Infer<typeof attachmentParentType>;
export const isAttachmentParentType = (
  parentType: ItemAttachment["parentType"],
): parentType is AttachmentParentType =>
  parentType !== attachmentBackgroundType && parentType !== commentType;

// Comments go wherever files do; a mindmapNode must be a topic.
export const commentParentType = attachmentParentType;
// A dated remark left on an item, oldest first. Comments are rows of their
// own, so they stay with an item across conversions that replace its ID.
export const commentsTable = defineTable("comments", {
  type: v.literal(commentType),
  id: v.string(),
  parentType: commentParentType,
  parentId: v.string(),
  content: v.string().with(undoIgnore()),
  contentDoc: v.optional(v.string()).with(undoIgnore()),
  createdAt: v.number(),
  // A reply's top-level comment on the same item. Replies are one level deep.
  replyToId: v.optional(v.string()),
  // Set by every text change after creation.
  editedAt: v.optional(v.number()).with(undoIgnore()),
  createdBy: v.optional(v.string()),
  createdByAgent: v.optional(v.string()),
})
  .index("byIds", ["id"])
  .index("byParentCreatedAt", ["parentType", "parentId", "createdAt", "id"]);
registerSpaceSyncableTable(commentsTable, commentType);
registerRichTextFields(commentsTable.tableName, [
  { docField: "contentDoc", textField: "content", kind: "content" },
]);

export type Comment = ExtractSchema<typeof commentsTable>;
export type CommentParentType = Infer<typeof commentParentType>;
export const isComment = isObjectType<Comment>(commentType);

export const trashedTaskType = "trashedTask";
// A deleted Task's or Note's snapshot, keyed by its ID. Restoring re-inserts
// the snapshot rows, which revives their tombstoned IDs.
export const trashedTasksTable = defineTable("trashed_tasks", {
  type: v.literal(trashedTaskType),
  id: v.string(),
  trashedAt: v.number(),
  // JSON-encoded TrashSnapshot: synced rows carry only primitive values.
  snapshot: v.string(),
})
  .index("byIds", ["id"])
  .index("byTrashedAtId", ["trashedAt", "id"]);
registerSpaceSyncableTable(trashedTasksTable, trashedTaskType);

export type TrashedTaskRow = ExtractSchema<typeof trashedTasksTable>;

// External calendar tables are written only by the server's calendar fetcher.
export const externalCalendarType = "externalCalendar";
export const externalCalendarsTable = defineTable("external_calendars", {
  type: v.literal(externalCalendarType),
  id: v.string(),
  sourceId: v.string(),
  name: v.string(),
  color: v.union(v.string(), v.null()),
  // JSON-encoded lowercased addresses of the account, to find its replies to
  // invitations. Synced rows carry only primitive values.
  ownerEmails: v.string(),
}).index("byIds", ["id"]);
registerSpaceSyncableTable(externalCalendarsTable, externalCalendarType, {
  serverOwned: true,
});
export type ExternalCalendar = ExtractSchema<typeof externalCalendarsTable>;

export const externalEventType = "externalEvent";
// One row per event series, identified by its UID within the calendar;
// occurrences are expanded on read.
export const externalEventsTable = defineTable("external_events", {
  type: v.literal(externalEventType),
  id: v.string(),
  calendarId: v.string(),
  // CalDAV resource href, or the event UID for ICS feeds.
  resource: v.string(),
  // CalDAV resource ETag; null for ICS feeds.
  etag: v.union(v.string(), v.null()),
  // VCALENDAR with the UID's VEVENTs and the VTIMEZONEs they reference.
  ics: v.string(),
  // UTC ms bounds of all occurrences, padded so floating and all-day times
  // stay inside them in any timezone. seriesEnd is MAX_SAFE_INTEGER when the
  // series never ends.
  seriesStart: v.number(),
  seriesEnd: v.number(),
  // "short" when the bounds span at most SHORT_SERIES_MS, so a range read can
  // seek short series by start and scan only the few long ones by end.
  span: v.union(v.literal("short"), v.literal("long")),
})
  .index("byIds", ["id"])
  .index("byCalendarResource", ["calendarId", "resource"])
  .index("bySeriesStart", ["seriesStart", "id"])
  .index("bySpanEnd", ["span", "seriesEnd", "id"]);
registerSpaceSyncableTable(externalEventsTable, externalEventType, {
  serverOwned: true,
});
export type ExternalEvent = ExtractSchema<typeof externalEventsTable>;

// The email of each user who has synced or used the API in the space, so
// clients can name creators offline. The server writes a row from its account
// table; members never write it.
export const memberProfileType = "memberProfile";
export const memberProfilesTable = defineTable("member_profiles", {
  type: v.literal(memberProfileType),
  // The user's ID.
  id: v.string(),
  email: v.string(),
}).index("byIds", ["id"]);
registerSpaceSyncableTable(memberProfilesTable, memberProfileType, {
  serverOwned: true,
});
export type MemberProfile = ExtractSchema<typeof memberProfilesTable>;

// The name of each AI assistant (agent) that has written in the space, so
// clients can name `createdByAgent` offline. Agents live in the server's main
// DB; the server writes this copy when an agent calls MCP in the space.
export const agentProfileType = "agentProfile";
export const agentProfilesTable = defineTable("agent_profiles", {
  type: v.literal(agentProfileType),
  // The agent's ID.
  id: v.string(),
  // The user the agent acts for.
  userId: v.string(),
  name: v.string(),
}).index("byIds", ["id"]);
registerSpaceSyncableTable(agentProfilesTable, agentProfileType, {
  serverOwned: true,
});
export type AgentProfile = ExtractSchema<typeof agentProfilesTable>;

export const taskTrashSnapshot = v.object({
  task: tasksTable.v(),
  checklistItems: v.array(checklistItemsTable.v()),
  dailyEntry: v.union(dailyEntriesTable.v(), v.null()),
  stashEntry: v.union(stashEntriesTable.v(), v.null()),
  // Absent in snapshots taken before mindmaps existed.
  mindmapNodes: v.optional(v.array(mindmapNodesTable.v())),
});
export type TaskTrashSnapshot = Infer<typeof taskTrashSnapshot>;
export const noteTrashSnapshot = v.object({
  note: notesTable.v(),
  mindmapNodes: v.optional(v.array(mindmapNodesTable.v())),
});
export type NoteTrashSnapshot = Infer<typeof noteTrashSnapshot>;
export const trashSnapshot = v.union(taskTrashSnapshot, noteTrashSnapshot);
export type TrashSnapshot = Infer<typeof trashSnapshot>;
export type TrashedTask = TrashSnapshot & { id: string; trashedAt: number };

export const item = v.union(
  tasksTable.v(),
  taskTemplatesTable.v(),
  notesTable.v(),
);
export type Item = Infer<typeof item>;
export type ItemType = Item["type"];

export const itemType = v.union(
  v.literal(taskType),
  v.literal(taskTemplateType),
  v.literal(noteType),
);

export const entry = v.union(dailyEntriesTable.v(), stashEntriesTable.v());
export type Entry = Infer<typeof entry>;
export type EntryType = Entry["type"];

export const entryType = v.union(
  v.literal(dailyEntryType),
  v.literal(stashEntryType),
);

export const listItem = v.union(
  tasksTable.v(),
  taskTemplatesTable.v(),
  notesTable.v(),
  dailyEntriesTable.v(),
  stashEntriesTable.v(),
);
export type ListItem = Infer<typeof listItem>;
export type ListItemType = ListItem["type"];

export const listItemType = v.union(
  v.literal(taskType),
  v.literal(taskTemplateType),
  v.literal(noteType),
  v.literal(dailyEntryType),
  v.literal(stashEntryType),
);

export const possibleModel = v.union(
  tasksTable.v(),
  taskTemplatesTable.v(),
  notesTable.v(),
  projectsTable.v(),
  dailyListsTable.v(),
  projectSectionsTable.v(),
  dailyEntriesTable.v(),
  stashEntriesTable.v(),
  checklistItemsTable.v(),
);

export type AnyModel = Infer<typeof possibleModel>;
export type AnyModelType = AnyModel["type"] | "stash";
export type AnyTable =
  | typeof tasksTable
  | typeof taskTemplatesTable
  | typeof notesTable
  | typeof dailyListsTable
  | typeof projectsTable
  | typeof projectFoldersTable
  | typeof dailyEntriesTable
  | typeof projectSectionsTable
  | typeof stashEntriesTable
  | typeof checklistItemsTable
  | typeof trashedTasksTable
  | typeof externalCalendarsTable
  | typeof externalEventsTable
  | typeof memberProfilesTable
  | typeof agentProfilesTable
  | typeof mindmapsTable
  | typeof mindmapNodesTable
  | typeof attachmentsTable
  | typeof itemAttachmentsTable
  | typeof commentsTable;

export const possibleModelType = v.union(
  v.literal(taskType),
  v.literal(taskTemplateType),
  v.literal(noteType),
  v.literal(projectType),
  v.literal(dailyListType),
  v.literal(projectSectionType),
  v.literal(dailyEntryType),
  v.literal(stashEntryType),
  v.literal(checklistItemType),
  v.literal("stash"),
);
