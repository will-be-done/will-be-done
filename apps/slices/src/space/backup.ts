import {
  v,
  deleteRows,
  insert,
  selectFrom,
  upsert,
} from "@will-be-done/hyperdb";
import { action, selector } from "../builders";
import { getDMY, isValidTaskDuration, isValidTaskTime } from "./utils";
import { allChecklistItems } from "./checklistItems";
import { allProjectSections } from "./projectSections";
import { allProjects } from "./projectsAll";
import { allTasks } from "./tasks";
import { allTaskTemplates } from "./taskTemplates";
import { allNotes } from "./notes";
import { dailyListAllIds, dailyListById, dailyListGetId } from "./dailyLists";
import { dailyEntryAllIds, dailyEntryById } from "./dailyEntries";
import { inboxProjectId as getInboxProjectId } from "./projects";
import { presetBackgroundOf } from "./presetBackgrounds";
import { appTypeTablesMap } from "./maps";
import {
  registeredSpaceSyncableTables,
  serverOwnedSpaceTables,
} from "./syncMap";
import {
  AnyModel,
  type Attachment,
  attachmentBackgroundType,
  attachmentParentType,
  attachmentsTable,
  attachmentType,
  type ItemAttachment,
  itemAttachmentsTable,
  type Comment,
  commentParentType,
  type CommentParentType,
  commentsTable,
  commentType,
  itemAttachmentType,
  ChecklistItem,
  checklistItemType,
  ChecklistParentType,
  DailyList,
  dailyListsTable,
  dailyListType,
  Project,
  ProjectSection,
  projectSectionType,
  dailyEntryType,
  projectType,
  Task,
  DailyEntry,
  type Mindmap,
  type MindmapNode,
  mindmapNodesTable,
  mindmapNodeType,
  mindmapsTable,
  projectFoldersTable,
  projectFolderType,
  type ProjectFolder,
  mindmapType,
  TaskTemplate,
  taskTemplateType,
  Note,
  noteType,
  taskType,
  trashedTasksTable,
  trashedTaskType,
  trashSnapshot,
  type TrashedTaskRow,
  type TrashSnapshot,
  keepSensitive,
} from "./tables";
import { uuidv7 } from "uuidv7";
import {
  attachmentRowProblem,
  imageSizeProblem,
  mindmapBackgroundParentId,
  projectBackgroundParentId,
  dailyBackgroundAttachmentId,
  timelineBackgroundParentId,
} from "./attachments";
import {
  createdByField,
  keepCreatedBy,
  withoutCreator,
  type Creator,
} from "../traits";

// TODO: use type from  vackupValidator
interface ProjectSectionBackup {
  id: string;
  title: string;
  projectId: string;
  createdAt: number;
  createdBy?: string;
  createdByAgent?: string;
  orderToken: string;
}

interface TaskBackup {
  coverAttachmentId?: string | null;
  id: string;
  title: string;
  content?: string;
  state: "todo" | "done";
  projectSectionId: string;
  orderToken: string;
  lastToggledAt: number;
  createdAt: number;
  createdBy?: string;
  createdByAgent?: string;
  nature?: "red" | "green" | "unknown";
  sensitive?: boolean;
  templateId: string | null;
  templateDate: number | null;
  durationMinutes?: number;
  // Legacy fields for backwards compatibility (when loading old backups)
  dailyListId?: string | null;
  dailyListOrderToken?: string | null;
}

interface ProjectBackup {
  id: string;
  title: string;
  icon: string;
  color?: string | null;
  isInbox: boolean;
  parentId?: string | null;
  orderToken: string;
  createdAt: number;
}

interface ProjectFolderBackup {
  id: string;
  title: string;
  parentId: string | null;
  orderToken: string;
  createdAt: number;
  createdBy?: string;
  createdByAgent?: string;
}

interface DailyListBackup {
  id: string;
  date: string;
}

interface DailyEntryBackup {
  id: string;
  taskId?: string; // Optional only when loading backups from the task-id era.
  orderToken: string;
  listId: string; // dailyListId
  createdAt: number;
  time?: string;
}

interface TaskTemplateBackup {
  coverAttachmentId?: string | null;
  id: string;
  title: string;
  content?: string;
  orderToken: string;
  repeatRule: string;
  repeatRuleDtStart?: number;
  createdAt: number;
  createdBy?: string;
  createdByAgent?: string;
  lastGeneratedAt: number;
  projectSectionId: string;
  time?: string;
  durationMinutes?: number;
  sensitive?: boolean;
}

interface NoteBackup {
  coverAttachmentId?: string | null;
  id: string;
  title: string;
  content?: string;
  orderToken: string;
  createdAt: number;
  createdBy?: string;
  createdByAgent?: string;
  projectSectionId: string;
  sensitive?: boolean;
}

interface ChecklistItemBackup {
  id: string;
  parentId: string;
  parentType: ChecklistParentType;
  orderToken: string;
  state: "todo" | "done";
  content: string;
  createdAt: number;
  createdBy?: string;
  createdByAgent?: string;
  checkedAt: number | null;
}

interface MindmapBackup {
  id: string;
  title: string;
  orderToken: string;
  createdAt: number;
  createdBy?: string;
  createdByAgent?: string;
}

interface MindmapNodeBackup {
  id: string;
  mindmapId: string;
  parentId: string | null;
  x?: number;
  y?: number;
  orderToken: string;
  side: "left" | "right";
  taskId: string | null;
  noteId?: string;
  title: string;
  content?: string;
  coverAttachmentId?: string | null;
  sensitive?: boolean;
  collapsed: boolean;
  createdAt: number;
  createdBy?: string;
  createdByAgent?: string;
}

interface AttachmentBackup {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  createdAt: number;
  createdBy?: string;
  createdByAgent?: string;
  width?: number;
  height?: number;
}

interface ItemAttachmentBackup {
  id: string;
  attachmentId: string;
  parentId: string;
  parentType: ItemAttachment["parentType"];
  orderToken: string;
  createdAt: number;
  panelOpacity?: number;
}

interface CommentBackup {
  id: string;
  parentType: CommentParentType;
  parentId: string;
  content: string;
  createdAt: number;
  replyToId?: string;
  editedAt?: number;
  createdBy?: string;
  createdByAgent?: string;
}

interface TrashedTaskBackup {
  id: string;
  trashedAt: number;
  snapshot: string;
}

export interface Backup {
  tasks: TaskBackup[];
  projects: ProjectBackup[];
  projectFolders?: ProjectFolderBackup[];
  dailyLists: DailyListBackup[];
  taskTemplates: TaskTemplateBackup[];
  projectSections: ProjectSectionBackup[];
  dailyEntries?: DailyEntryBackup[];
  checklistItems?: ChecklistItemBackup[];
  trashedTasks?: TrashedTaskBackup[];
  mindmaps?: MindmapBackup[];
  mindmapNodes?: MindmapNodeBackup[];
  notes?: NoteBackup[];
  // File bytes travel next to the backup, in the export archive.
  attachments?: AttachmentBackup[];
  itemAttachments?: ItemAttachmentBackup[];
  comments?: CommentBackup[];
}

interface LegacyEntryBackupFields {
  dailyListProjections?: DailyEntryBackup[];
}

interface LegacyTaskBackup extends Omit<TaskBackup, "projectSectionId"> {
  projectCategoryId: string;
}

interface LegacyTaskTemplateBackup extends Omit<
  TaskTemplateBackup,
  "projectSectionId"
> {
  projectCategoryId: string;
}

interface LegacyBackup
  extends
    Omit<Backup, "tasks" | "taskTemplates" | "projectSections">,
    LegacyEntryBackupFields {
  tasks: LegacyTaskBackup[];
  taskTemplates: LegacyTaskTemplateBackup[];
  projectCategories: ProjectSectionBackup[];
}

type BackupInput = Backup & LegacyEntryBackupFields;

const backupSchema = v.object({
  tasks: v.array(
    v.object({
      id: v.string(),
      title: v.string(),
      content: v.optional(v.string()),
      state: v.union(v.literal("todo"), v.literal("done")),
      projectSectionId: v.string(),
      orderToken: v.string(),
      lastToggledAt: v.number(),
      createdAt: v.number(),
      createdBy: v.optional(v.string()),
      createdByAgent: v.optional(v.string()),
      nature: v.optional(
        v.union(v.literal("red"), v.literal("green"), v.literal("unknown")),
      ),
      templateId: v.union(v.string(), v.null()),
      templateDate: v.union(v.number(), v.null()),
      coverAttachmentId: v.optional(v.union(v.string(), v.null())),
      durationMinutes: v.optional(v.number()),
      sensitive: v.optional(v.boolean()),
      dailyListId: v.optional(v.union(v.string(), v.null())),
      dailyListOrderToken: v.optional(v.union(v.string(), v.null())),
    }),
  ),
  projects: v.array(
    v.object({
      id: v.string(),
      title: v.string(),
      icon: v.string(),
      color: v.optional(v.union(v.string(), v.null())),
      isInbox: v.boolean(),
      parentId: v.optional(v.union(v.string(), v.null())),
      orderToken: v.string(),
      createdAt: v.number(),
      createdBy: v.optional(v.string()),
      createdByAgent: v.optional(v.string()),
    }),
  ),
  projectFolders: v.optional(
    v.array(
      v.object({
        id: v.string(),
        title: v.string(),
        parentId: v.union(v.string(), v.null()),
        orderToken: v.string(),
        createdAt: v.number(),
      }),
    ),
  ),
  dailyLists: v.array(
    v.object({
      id: v.string(),
      date: v.string(),
    }),
  ),
  taskTemplates: v.array(
    v.object({
      id: v.string(),
      title: v.string(),
      content: v.optional(v.string()),
      orderToken: v.string(),
      repeatRule: v.string(),
      repeatRuleDtStart: v.optional(v.number()),
      coverAttachmentId: v.optional(v.union(v.string(), v.null())),
      createdAt: v.number(),
      createdBy: v.optional(v.string()),
      createdByAgent: v.optional(v.string()),
      lastGeneratedAt: v.number(),
      projectSectionId: v.string(),
      time: v.optional(v.string()),
      durationMinutes: v.optional(v.number()),
      sensitive: v.optional(v.boolean()),
    }),
  ),
  projectSections: v.array(
    v.object({
      id: v.string(),
      title: v.string(),
      projectId: v.string(),
      createdAt: v.number(),
      createdBy: v.optional(v.string()),
      createdByAgent: v.optional(v.string()),
      orderToken: v.string(),
    }),
  ),
  dailyEntries: v.optional(
    v.array(
      v.object({
        id: v.string(),
        taskId: v.optional(v.string()),
        orderToken: v.string(),
        listId: v.string(),
        createdAt: v.number(),
        time: v.optional(v.string()),
      }),
    ),
  ),
  dailyListProjections: v.optional(
    v.array(
      v.object({
        id: v.string(),
        taskId: v.optional(v.string()),
        orderToken: v.string(),
        listId: v.string(),
        createdAt: v.number(),
      }),
    ),
  ),
  checklistItems: v.optional(
    v.array(
      v.object({
        id: v.string(),
        parentId: v.string(),
        parentType: v.union(v.literal("task"), v.literal("template")),
        orderToken: v.string(),
        state: v.union(v.literal("todo"), v.literal("done")),
        content: v.string(),
        createdAt: v.number(),
        createdBy: v.optional(v.string()),
        createdByAgent: v.optional(v.string()),
        checkedAt: v.union(v.number(), v.null()),
      }),
    ),
  ),
  trashedTasks: v.optional(
    v.array(
      v.object({
        id: v.string(),
        trashedAt: v.number(),
        snapshot: v.string(),
      }),
    ),
  ),
  mindmaps: v.optional(
    v.array(
      v.object({
        id: v.string(),
        title: v.string(),
        orderToken: v.string(),
        createdAt: v.number(),
        createdBy: v.optional(v.string()),
        createdByAgent: v.optional(v.string()),
      }),
    ),
  ),
  mindmapNodes: v.optional(
    v.array(
      v.object({
        id: v.string(),
        mindmapId: v.string(),
        parentId: v.union(v.string(), v.null()),
        x: v.optional(v.number()),
        y: v.optional(v.number()),
        orderToken: v.string(),
        side: v.union(v.literal("left"), v.literal("right")),
        taskId: v.union(v.string(), v.null()),
        noteId: v.optional(v.string()),
        title: v.string(),
        content: v.optional(v.string()),
        coverAttachmentId: v.optional(v.union(v.string(), v.null())),
        sensitive: v.optional(v.boolean()),
        collapsed: v.boolean(),
        createdAt: v.number(),
        createdBy: v.optional(v.string()),
        createdByAgent: v.optional(v.string()),
      }),
    ),
  ),
  notes: v.optional(
    v.array(
      v.object({
        id: v.string(),
        title: v.string(),
        content: v.optional(v.string()),
        orderToken: v.string(),
        createdAt: v.number(),
        createdBy: v.optional(v.string()),
        createdByAgent: v.optional(v.string()),
        projectSectionId: v.string(),
        coverAttachmentId: v.optional(v.union(v.string(), v.null())),
        sensitive: v.optional(v.boolean()),
      }),
    ),
  ),
  attachments: v.optional(
    v.array(
      v.object({
        id: v.string(),
        name: v.string(),
        mimeType: v.string(),
        size: v.number(),
        sha256: v.string(),
        createdAt: v.number(),
        createdBy: v.optional(v.string()),
        createdByAgent: v.optional(v.string()),
        width: v.optional(v.number()),
        height: v.optional(v.number()),
      }),
    ),
  ),
  itemAttachments: v.optional(
    v.array(
      v.object({
        id: v.string(),
        attachmentId: v.string(),
        parentId: v.string(),
        // Backgrounds of surfaces this version does not know are dropped.
        parentType: v.union(
          attachmentParentType,
          v.literal(attachmentBackgroundType),
          v.literal(commentType),
        ),
        orderToken: v.string(),
        createdAt: v.number(),
        panelOpacity: v.optional(v.number()),
      }),
    ),
  ),
  comments: v.optional(
    v.array(
      v.object({
        id: v.string(),
        parentType: commentParentType,
        parentId: v.string(),
        content: v.string(),
        createdAt: v.number(),
        replyToId: v.optional(v.string()),
        editedAt: v.optional(v.number()),
        createdBy: v.optional(v.string()),
        createdByAgent: v.optional(v.string()),
      }),
    ),
  ),
});

const legacyBackupSchema = v.object({
  tasks: v.array(
    v.object({
      id: v.string(),
      title: v.string(),
      content: v.optional(v.string()),
      state: v.union(v.literal("todo"), v.literal("done")),
      projectCategoryId: v.string(),
      orderToken: v.string(),
      lastToggledAt: v.number(),
      createdAt: v.number(),
      nature: v.optional(
        v.union(v.literal("red"), v.literal("green"), v.literal("unknown")),
      ),
      templateId: v.union(v.string(), v.null()),
      templateDate: v.union(v.number(), v.null()),
      dailyListId: v.optional(v.union(v.string(), v.null())),
      dailyListOrderToken: v.optional(v.union(v.string(), v.null())),
    }),
  ),
  projects: v.array(
    v.object({
      id: v.string(),
      title: v.string(),
      icon: v.string(),
      color: v.optional(v.union(v.string(), v.null())),
      isInbox: v.boolean(),
      orderToken: v.string(),
      createdAt: v.number(),
    }),
  ),
  dailyLists: v.array(
    v.object({
      id: v.string(),
      date: v.string(),
    }),
  ),
  taskTemplates: v.array(
    v.object({
      id: v.string(),
      title: v.string(),
      content: v.optional(v.string()),
      orderToken: v.string(),
      repeatRule: v.string(),
      repeatRuleDtStart: v.optional(v.number()),
      createdAt: v.number(),
      lastGeneratedAt: v.number(),
      projectCategoryId: v.string(),
    }),
  ),
  projectCategories: v.array(
    v.object({
      id: v.string(),
      title: v.string(),
      projectId: v.string(),
      createdAt: v.number(),
      orderToken: v.string(),
    }),
  ),
  dailyListProjections: v.optional(
    v.array(
      v.object({
        id: v.string(),
        taskId: v.optional(v.string()),
        orderToken: v.string(),
        listId: v.string(),
        createdAt: v.number(),
      }),
    ),
  ),
  dailyEntries: v.optional(
    v.array(
      v.object({
        id: v.string(),
        taskId: v.optional(v.string()),
        orderToken: v.string(),
        listId: v.string(),
        createdAt: v.number(),
      }),
    ),
  ),
  checklistItems: v.optional(
    v.array(
      v.object({
        id: v.string(),
        parentId: v.string(),
        parentType: v.union(v.literal("task"), v.literal("template")),
        orderToken: v.string(),
        state: v.union(v.literal("todo"), v.literal("done")),
        content: v.string(),
        createdAt: v.number(),
        checkedAt: v.union(v.number(), v.null()),
      }),
    ),
  ),
});

const backupInputSchema = v.union(backupSchema, legacyBackupSchema);

export function normalizeSpaceBackup(
  backup: BackupInput | LegacyBackup,
): Backup {
  const { dailyListProjections, ...backupWithoutLegacyEntries } = backup;
  const dailyEntries = backup.dailyEntries ?? dailyListProjections;
  const entryFields = dailyEntries === undefined ? {} : { dailyEntries };

  if ("projectSections" in backupWithoutLegacyEntries) {
    return {
      ...backupWithoutLegacyEntries,
      ...entryFields,
    };
  }

  const { projectCategories, tasks, taskTemplates, ...rest } =
    backupWithoutLegacyEntries;
  return {
    ...rest,
    ...entryFields,
    projectSections: projectCategories,
    tasks: tasks.map(({ projectCategoryId, ...task }) => ({
      ...task,
      projectSectionId: projectCategoryId,
    })),
    taskTemplates: taskTemplates.map(({ projectCategoryId, ...template }) => ({
      ...template,
      projectSectionId: projectCategoryId,
    })),
  };
}

// Restored values bypass action validation, so drop malformed ones instead of
// inserting rows the app cannot display.
function validTime(time: string | undefined, owner: string) {
  if (time === undefined || isValidTaskTime(time)) return time;
  console.warn(`Invalid time "${time}" omitted for ${owner}`);
  return undefined;
}

function validDuration(minutes: number | undefined, owner: string) {
  if (minutes === undefined || isValidTaskDuration(minutes)) return minutes;
  console.warn(`Invalid duration ${minutes} omitted for ${owner}`);
  return undefined;
}

function parseTrashSnapshot({ id, snapshot }: TrashedTaskBackup) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(snapshot);
  } catch {
    parsed = undefined;
  }
  const result = trashSnapshot.normalize(parsed);
  if (result.ok && !result.omitted) {
    if ("note" in result.value) {
      const { note, mindmapNodes } = result.value;
      if (
        note.id === id &&
        (mindmapNodes ?? []).every((node) => node.noteId === id)
      ) {
        return result.value;
      }
      console.warn(`Invalid trash snapshot omitted for note ${id}`);
      return undefined;
    }
    const { task, checklistItems, dailyEntry, stashEntry, mindmapNodes } =
      result.value;
    const belongsToTask =
      task.id === id &&
      (mindmapNodes ?? []).every((node) => node.taskId === id) &&
      checklistItems.every(
        (item) => item.parentType === taskType && item.parentId === id,
      ) &&
      (!dailyEntry || dailyEntry.taskId === id) &&
      (!stashEntry || stashEntry.taskId === id);
    if (belongsToTask) return result.value;
  }
  console.warn(`Invalid trash snapshot omitted for task ${id}`);
  return undefined;
}

const getNewModels = action({
  name: "getNewModels",
  args: { backup: backupSchema },
  handler: function* getNewModels({ backup }) {
    const models: AnyModel[] = [];
    // Imports carry no creator, so their rows are the importing user's.
    const importedBy = yield* createdByField();
    const creatorOf = (row: Creator) =>
      row.createdBy === undefined ? importedBy : keepCreatedBy(row);

    const inboxProjectIdInBackup = backup.projects.find((p) => p.isInbox)?.id;
    const inboxProjectId = yield* getInboxProjectId({});

    // First, create all projects
    for (const projectBackup of backup.projects) {
      const project: Project = {
        type: projectType,
        id: projectBackup.isInbox
          ? yield* getInboxProjectId({})
          : projectBackup.id,
        title: projectBackup.title,
        icon: projectBackup.icon,
        ...(projectBackup.color == null ? {} : { color: projectBackup.color }),
        isInbox: projectBackup.isInbox,
        ...(projectBackup.parentId == null
          ? {}
          : { parentId: projectBackup.parentId }),
        orderToken: projectBackup.orderToken,
        createdAt: projectBackup.createdAt,
        ...creatorOf(projectBackup),
      };

      models.push(project);
    }

    for (const sectionBackup of backup.projectSections) {
      const section: ProjectSection = {
        type: projectSectionType,
        id: sectionBackup.id,
        title: sectionBackup.title,
        projectId:
          sectionBackup.projectId === inboxProjectIdInBackup
            ? inboxProjectId
            : sectionBackup.projectId,
        createdAt: sectionBackup.createdAt,
        ...creatorOf(sectionBackup),
        orderToken: sectionBackup.orderToken,
      };

      models.push(section);
    }

    const dailyEntriesByTaskId = new Map<string, DailyEntryBackup[]>();
    if (backup.dailyEntries) {
      for (const entry of backup.dailyEntries) {
        const taskId = entry.taskId ?? entry.id;
        const existing = dailyEntriesByTaskId.get(taskId) || [];
        existing.push(entry);
        dailyEntriesByTaskId.set(taskId, existing);
      }
    }
    const selectedDailyEntries = new Set(
      [...dailyEntriesByTaskId.values()].map((entries) =>
        entries.reduce((latest, entry) =>
          entry.createdAt > latest.createdAt ||
          (entry.createdAt === latest.createdAt && entry.id > latest.id)
            ? entry
            : latest,
        ),
      ),
    );

    // Then create all tasks
    for (const taskBackup of backup.tasks) {
      const section = backup.projectSections.find(
        (p) => p.id === taskBackup.projectSectionId,
      );
      if (!section) {
        console.warn(
          `Project section ${taskBackup.projectSectionId} not found for task ${taskBackup.id}`,
        );
        continue;
      }

      const durationMinutes = validDuration(
        taskBackup.durationMinutes,
        `task ${taskBackup.id}`,
      );
      const task: Task = {
        type: taskType,
        id: taskBackup.id,
        title: taskBackup.title,
        ...(taskBackup.content === undefined
          ? {}
          : { content: taskBackup.content }),
        state: taskBackup.state,
        projectSectionId: taskBackup.projectSectionId,
        orderToken: taskBackup.orderToken,
        lastToggledAt: taskBackup.lastToggledAt,
        createdAt: taskBackup.createdAt,
        ...creatorOf(taskBackup),
        ...keepSensitive(taskBackup),
        nature: taskBackup.nature || "unknown",
        templateId: taskBackup.templateId ?? null,
        templateDate: taskBackup.templateDate ?? null,
        ...(taskBackup.coverAttachmentId === undefined
          ? {}
          : { coverAttachmentId: taskBackup.coverAttachmentId }),
        ...(durationMinutes === undefined ? {} : { durationMinutes }),
      };

      models.push(task);
    }

    const dailyListIdMap = new Map<string, string>();

    // Create daily lists
    for (const dailyListBackup of backup.dailyLists) {
      if (dailyListBackup.date.length !== 10) {
        dailyListBackup.date = getDMY(new Date(dailyListBackup.date));
      }

      const dailyList: DailyList = {
        type: dailyListType,
        id: yield* dailyListGetId({ date: dailyListBackup.date }),
        date: dailyListBackup.date,
      };

      dailyListIdMap.set(dailyListBackup.id, dailyList.id);

      models.push(dailyList);
    }

    // Create task templates
    for (const templateBackup of backup.taskTemplates || []) {
      const section = backup.projectSections.find(
        (p) => p.id === templateBackup.projectSectionId,
      );
      if (!section) {
        console.warn(
          `Project section ${templateBackup.projectSectionId} not found for template ${templateBackup.id}`,
        );
        continue;
      }

      const time = validTime(
        templateBackup.time,
        `template ${templateBackup.id}`,
      );
      const durationMinutes = validDuration(
        templateBackup.durationMinutes,
        `template ${templateBackup.id}`,
      );
      const template: TaskTemplate = {
        type: taskTemplateType,
        id: templateBackup.id,
        title: templateBackup.title,
        ...(templateBackup.content === undefined
          ? {}
          : { content: templateBackup.content }),
        orderToken: templateBackup.orderToken,
        repeatRule: templateBackup.repeatRule,
        repeatRuleDtStart:
          templateBackup.repeatRuleDtStart ?? templateBackup.createdAt,
        createdAt: templateBackup.createdAt,
        ...creatorOf(templateBackup),
        ...keepSensitive(templateBackup),
        lastGeneratedAt: templateBackup.lastGeneratedAt,
        ...(templateBackup.coverAttachmentId === undefined
          ? {}
          : { coverAttachmentId: templateBackup.coverAttachmentId }),
        projectSectionId: section.id,
        ...(time === undefined ? {} : { time }),
        ...(durationMinutes === undefined ? {} : { durationMinutes }),
      };

      models.push(template);
    }

    for (const noteBackup of backup.notes || []) {
      const section = backup.projectSections.find(
        (p) => p.id === noteBackup.projectSectionId,
      );
      if (!section) {
        console.warn(
          `Project section ${noteBackup.projectSectionId} not found for note ${noteBackup.id}`,
        );
        continue;
      }

      const note: Note = {
        type: noteType,
        id: noteBackup.id,
        title: noteBackup.title,
        ...(noteBackup.content === undefined
          ? {}
          : { content: noteBackup.content }),
        orderToken: noteBackup.orderToken,
        createdAt: noteBackup.createdAt,
        ...creatorOf(noteBackup),
        ...keepSensitive(noteBackup),
        ...(noteBackup.coverAttachmentId === undefined
          ? {}
          : { coverAttachmentId: noteBackup.coverAttachmentId }),
        projectSectionId: section.id,
      };

      models.push(note);
    }

    // Create entries from both independent-id backups and older task-id entries.
    if (backup.dailyEntries) {
      for (const entryBackup of backup.dailyEntries) {
        if (!selectedDailyEntries.has(entryBackup)) continue;

        const taskId = entryBackup.taskId || entryBackup.id;

        // Verify the task exists
        const taskExists = backup.tasks.some((t) => t.id === taskId);
        if (!taskExists) {
          console.warn(`Task ${taskId} not found for entry`);
          continue;
        }

        const time = validTime(entryBackup.time, `entry of task ${taskId}`);
        const entry: DailyEntry = {
          type: dailyEntryType,
          id: uuidv7(),
          taskId,
          orderToken: entryBackup.orderToken,
          dailyListId: dailyListIdMap.get(entryBackup.listId)!,
          createdAt: entryBackup.createdAt,
          ...(time === undefined ? {} : { time }),
        };

        models.push(entry);
      }
    }

    for (const itemBackup of backup.checklistItems || []) {
      const parentExists =
        itemBackup.parentType === taskType
          ? backup.tasks.some((task) => task.id === itemBackup.parentId)
          : (backup.taskTemplates || []).some(
              (template) => template.id === itemBackup.parentId,
            );

      if (!parentExists) {
        console.warn(
          `Checklist parent ${itemBackup.parentId} not found for checklist item ${itemBackup.id}`,
        );
        continue;
      }

      const checklistItem: ChecklistItem = {
        type: checklistItemType,
        id: itemBackup.id,
        parentId: itemBackup.parentId,
        parentType: itemBackup.parentType,
        orderToken: itemBackup.orderToken,
        state: itemBackup.state,
        content: itemBackup.content,
        createdAt: itemBackup.createdAt,
        ...creatorOf(itemBackup),
        checkedAt: itemBackup.checkedAt,
      };

      models.push(checklistItem);
    }

    // Handle legacy backup format where dailyListId was on tasks directly
    for (const taskBackup of backup.tasks) {
      // Skip if we already have an entry for this task.
      const hasEntry = backup.dailyEntries?.some(
        (p) => (p.taskId || p.id) === taskBackup.id,
      );
      if (hasEntry) continue;

      // Check if task has legacy dailyListId field
      if (taskBackup.dailyListId && taskBackup.dailyListOrderToken) {
        const entry: DailyEntry = {
          type: dailyEntryType,
          id: uuidv7(),
          taskId: taskBackup.id,
          orderToken: taskBackup.dailyListOrderToken,
          dailyListId: taskBackup.dailyListId,
          createdAt: taskBackup.createdAt,
        };

        models.push(entry);
      }
    }

    const liveItemIds = new Set(
      models
        .filter((model) => model.type === taskType || model.type === noteType)
        .map(({ id }) => id),
    );
    const trashedTasks: TrashedTaskRow[] = [];
    const trashedParents: string[] = [];
    for (const row of backup.trashedTasks || []) {
      if (liveItemIds.has(row.id)) continue;
      const snapshot = parseTrashSnapshot(row);
      if (!snapshot) continue;
      trashedParents.push(
        `${"note" in snapshot ? noteType : taskType}:${row.id}`,
      );
      if ("note" in snapshot) {
        trashedTasks.push({
          type: trashedTaskType,
          id: row.id,
          trashedAt: row.trashedAt,
          snapshot: JSON.stringify(snapshot satisfies TrashSnapshot),
        });
        continue;
      }

      // DailyList IDs are derived per space, so remap like live entries.
      const { dailyEntry } = snapshot;
      const dailyListId =
        dailyEntry && dailyListIdMap.get(dailyEntry.dailyListId);
      trashedTasks.push({
        type: trashedTaskType,
        id: row.id,
        trashedAt: row.trashedAt,
        snapshot: JSON.stringify({
          ...snapshot,
          dailyEntry:
            dailyEntry && dailyListId ? { ...dailyEntry, dailyListId } : null,
        } satisfies TrashSnapshot),
      });
    }

    const projectFolders: ProjectFolder[] = (backup.projectFolders || []).map(
      (folder) => ({ type: projectFolderType, ...folder }),
    );

    const mindmaps: Mindmap[] = (backup.mindmaps || []).map((mindmap) => ({
      type: mindmapType,
      ...mindmap,
      ...creatorOf(mindmap),
    }));
    const mindmapIds = new Set(mindmaps.map(({ id }) => id));
    const mindmapNodes: MindmapNode[] = [];
    for (const node of backup.mindmapNodes || []) {
      if (!mindmapIds.has(node.mindmapId)) {
        console.warn(`Mindmap ${node.mindmapId} not found for node ${node.id}`);
        continue;
      }
      // Its children then show as main branches, like any orphaned node.
      const itemIds = [node.taskId, node.noteId].filter((id) => id);
      if (itemIds.length > 0 && !itemIds.some((id) => liveItemIds.has(id!))) {
        console.warn(`Items ${itemIds.join(", ")} not found for mindmap node`);
        continue;
      }
      mindmapNodes.push({ type: mindmapNodeType, ...node, ...creatorOf(node) });
    }

    const attachments: Attachment[] = [];
    for (const attachment of backup.attachments || []) {
      const problem = attachmentRowProblem(attachment);
      if (problem) {
        console.warn(`Attachment ${attachment.id} omitted: ${problem}`);
        continue;
      }
      // A bad size is only a hint; the file and its links stay.
      const { width: _width, height: _height, ...unsized } = attachment;
      attachments.push({
        type: attachmentType,
        ...(imageSizeProblem(attachment) ? unsized : attachment),
        ...creatorOf(attachment),
      });
    }
    const attachmentIds = new Set(attachments.map(({ id }) => id));
    // Items in the trash keep their links too.
    const parentIds = new Set([
      ...models
        .filter(
          (model) =>
            model.type === taskType ||
            model.type === noteType ||
            model.type === taskTemplateType,
        )
        .map(({ type, id }) => `${type}:${id}`),
      ...mindmapNodes.map(({ id }) => `${mindmapNodeType}:${id}`),
      // A central topic shares its map's ID and may have no row.
      ...mindmaps.map(({ id }) => `${mindmapNodeType}:${id}`),
      ...trashedParents,
    ]);
    for (const parentId of [
      timelineBackgroundParentId,
      ...models
        .filter((model) => model.type === projectType)
        .map(({ id }) => projectBackgroundParentId(id)),
      ...mindmaps.map(({ id }) => mindmapBackgroundParentId(id)),
    ]) {
      parentIds.add(`${attachmentBackgroundType}:${parentId}`);
    }
    const comments: Comment[] = [];
    const backupComments = (backup.comments || []).filter((comment) => {
      if (parentIds.has(`${comment.parentType}:${comment.parentId}`)) {
        return true;
      }
      console.warn(`Comment ${comment.id} omitted: item not found`);
      return false;
    });
    const itemOf = (c: { parentType: string; parentId: string }) =>
      `${c.parentType}:${c.parentId}`;
    const topLevel = new Map(
      backupComments
        .filter((c) => c.replyToId === undefined)
        .map((c) => [c.id, itemOf(c)]),
    );
    for (const comment of backupComments) {
      if (
        comment.replyToId !== undefined &&
        topLevel.get(comment.replyToId) !== itemOf(comment)
      ) {
        console.warn(
          `Comment ${comment.id} omitted: replied comment not found`,
        );
        continue;
      }
      comments.push({
        type: commentType,
        ...withoutCreator(comment),
        ...creatorOf(comment),
      });
    }
    for (const comment of comments)
      parentIds.add(`${commentType}:${comment.id}`);

    const backupInboxBackground =
      inboxProjectIdInBackup &&
      projectBackgroundParentId(inboxProjectIdInBackup);
    const itemAttachments: ItemAttachment[] = [];
    for (const backupLink of backup.itemAttachments || []) {
      const link =
        backupLink.parentType === attachmentBackgroundType &&
        backupLink.parentId === backupInboxBackground
          ? {
              ...backupLink,
              parentId: projectBackgroundParentId(inboxProjectId),
            }
          : backupLink;
      const isDaily =
        link.parentType === attachmentBackgroundType &&
        link.parentId === timelineBackgroundParentId &&
        link.attachmentId === dailyBackgroundAttachmentId;
      const isPreset =
        link.parentType === attachmentBackgroundType &&
        presetBackgroundOf(link.attachmentId) !== undefined;
      if (
        (!isDaily && !isPreset && !attachmentIds.has(link.attachmentId)) ||
        !parentIds.has(`${link.parentType}:${link.parentId}`)
      ) {
        console.warn(`Attachment link ${link.id} omitted: target not found`);
        continue;
      }
      itemAttachments.push({ type: itemAttachmentType, ...link });
    }
    return {
      models,
      projectFolders,
      trashedTasks,
      mindmaps,
      mindmapNodes,
      attachments,
      itemAttachments,
      comments,
    };
  },
});

export const loadSpaceBackup = action({
  name: "loadSpaceBackup",
  args: { backup: backupInputSchema },
  handler: function* loadSpaceBackup({ backup }) {
    for (const table of registeredSpaceSyncableTables) {
      // DailyLists are deterministic, ensure-only scaffolding. A backup that
      // omits a date must not turn that absence into a tombstone.
      if (table === dailyListsTable) continue;
      // The server refills these from their sources; deleting them would sync
      // tombstones for every event.
      if (serverOwnedSpaceTables.has(table)) continue;
      const allIds = (yield* selectFrom(table, "byIds")).map((r) => r.id);

      yield* deleteRows(table, allIds);
    }

    const {
      models,
      projectFolders,
      trashedTasks,
      mindmaps,
      mindmapNodes,
      attachments,
      itemAttachments,
      comments,
    } = yield* getNewModels({
      backup: normalizeSpaceBackup(backup),
    });
    const modelsByTable = new Map<
      (typeof registeredSpaceSyncableTables)[number],
      AnyModel[]
    >();

    for (const model of models) {
      const table = appTypeTablesMap[model.type];
      const tableModels = modelsByTable.get(table) || [];
      tableModels.push(model);
      modelsByTable.set(table, tableModels);
    }

    for (const [table, tableModels] of modelsByTable) {
      if (table === dailyListsTable) {
        yield* upsert(dailyListsTable, tableModels as DailyList[]);
      } else {
        yield* insert(table, tableModels);
      }
    }
    if (trashedTasks.length > 0) yield* insert(trashedTasksTable, trashedTasks);
    if (projectFolders.length > 0) {
      yield* insert(projectFoldersTable, projectFolders);
    }
    if (mindmaps.length > 0) yield* insert(mindmapsTable, mindmaps);
    if (mindmapNodes.length > 0) {
      yield* insert(mindmapNodesTable, mindmapNodes);
    }
    if (attachments.length > 0) yield* insert(attachmentsTable, attachments);
    if (itemAttachments.length > 0) {
      yield* insert(itemAttachmentsTable, itemAttachments);
    }
    if (comments.length > 0) yield* insert(commentsTable, comments);
  },
});

export const getSpaceBackup = selector({
  name: "getSpaceBackup",
  args: {},
  handler: function* getSpaceBackup() {
    const tasks: Task[] = yield* allTasks({});
    const projects: Project[] = yield* allProjects({});
    const taskTemplates: TaskTemplate[] = yield* allTaskTemplates({});
    const notes: Note[] = yield* allNotes({});
    const checklistItems: ChecklistItem[] = yield* allChecklistItems({});
    const trashedTasks = yield* selectFrom(trashedTasksTable, "byIds");
    const projectFolders = yield* selectFrom(projectFoldersTable, "byIds");
    const mindmaps = yield* selectFrom(mindmapsTable, "byIds");
    const mindmapNodes = yield* selectFrom(mindmapNodesTable, "byIds");
    const attachments = yield* selectFrom(attachmentsTable, "byIds");
    const itemAttachments = yield* selectFrom(itemAttachmentsTable, "byIds");
    const comments = yield* selectFrom(commentsTable, "byIds");
    const dailyLists: DailyList[] = [];

    // Get all daily lists
    const allDailyListIds = yield* dailyListAllIds({});
    for (const id of allDailyListIds) {
      const dailyList = yield* dailyListById({ id });
      if (dailyList) {
        dailyLists.push(dailyList);
      }
    }

    // Get all entries
    const entries: DailyEntry[] = [];
    const allEntryIds = yield* dailyEntryAllIds({});
    for (const id of allEntryIds) {
      const entry = yield* dailyEntryById({ id });
      if (entry) {
        entries.push(entry);
      }
    }

    const allSections = yield* allProjectSections({});

    return {
      projectSections: allSections.map((group) => ({
        id: group.id,
        title: group.title,
        projectId: group.projectId,
        createdAt: group.createdAt,
        ...keepCreatedBy(group),
        orderToken: group.orderToken,
      })),
      tasks: tasks.map((task) => ({
        id: task.id,
        title: task.title,
        state: task.state,
        orderToken: task.orderToken,
        lastToggledAt: task.lastToggledAt,
        createdAt: task.createdAt,
        ...keepCreatedBy(task),
        ...keepSensitive(task),
        templateId: task.templateId,
        templateDate: task.templateDate,
        ...(task.coverAttachmentId === undefined
          ? {}
          : { coverAttachmentId: task.coverAttachmentId }),
        projectSectionId: task.projectSectionId,
        content: task.content || "",
        ...(task.durationMinutes == null
          ? {}
          : { durationMinutes: task.durationMinutes }),
      })),
      projects: projects.map((project) => ({
        id: project.id,
        title: project.title,
        icon: project.icon,
        ...(project.color == null ? {} : { color: project.color }),
        isInbox: project.isInbox,
        ...(project.parentId == null ? {} : { parentId: project.parentId }),
        orderToken: project.orderToken,
        createdAt: project.createdAt,
        ...keepCreatedBy(project),
      })),
      projectFolders: projectFolders.map(
        ({ id, title, parentId, orderToken, createdAt }) => ({
          id,
          title,
          parentId,
          orderToken,
          createdAt,
        }),
      ),
      dailyLists: dailyLists.map((dailyList) => ({
        id: dailyList.id,
        date: dailyList.date,
      })),
      dailyEntries: entries.map((entry) => ({
        id: entry.id,
        taskId: entry.taskId,
        orderToken: entry.orderToken,
        listId: entry.dailyListId,
        createdAt: entry.createdAt,
        ...(entry.time == null ? {} : { time: entry.time }),
      })),
      taskTemplates: taskTemplates.map((template) => ({
        id: template.id,
        title: template.title,
        content: template.content || "",
        orderToken: template.orderToken,
        repeatRule: template.repeatRule,
        repeatRuleDtStart: template.repeatRuleDtStart,
        createdAt: template.createdAt,
        ...keepCreatedBy(template),
        ...keepSensitive(template),
        lastGeneratedAt: template.lastGeneratedAt,
        ...(template.coverAttachmentId === undefined
          ? {}
          : { coverAttachmentId: template.coverAttachmentId }),
        projectSectionId: template.projectSectionId,
        ...(template.time == null ? {} : { time: template.time }),
        ...(template.durationMinutes == null
          ? {}
          : { durationMinutes: template.durationMinutes }),
      })),
      checklistItems: checklistItems.map((item) => ({
        id: item.id,
        parentId: item.parentId,
        parentType: item.parentType,
        orderToken: item.orderToken,
        state: item.state,
        content: item.content,
        createdAt: item.createdAt,
        ...keepCreatedBy(item),
        checkedAt: item.checkedAt,
      })),
      trashedTasks: trashedTasks.map(({ id, trashedAt, snapshot }) => ({
        id,
        trashedAt,
        snapshot,
      })),
      mindmaps: mindmaps.map(
        ({ id, title, orderToken, createdAt, ...creator }) => ({
          id,
          title,
          orderToken,
          createdAt,
          ...keepCreatedBy(creator),
        }),
      ),
      mindmapNodes: mindmapNodes.map(
        ({
          type: _type,
          titleDoc: _titleDoc,
          contentDoc: _contentDoc,
          ...node
        }) => node,
      ),
      notes: notes.map((note) => ({
        id: note.id,
        title: note.title,
        content: note.content || "",
        orderToken: note.orderToken,
        createdAt: note.createdAt,
        ...keepCreatedBy(note),
        ...keepSensitive(note),
        ...(note.coverAttachmentId === undefined
          ? {}
          : { coverAttachmentId: note.coverAttachmentId }),
        projectSectionId: note.projectSectionId,
      })),
      attachments: attachments.map(({ type: _type, ...attachment }) => ({
        ...attachment,
      })),
      itemAttachments: itemAttachments.map(({ type: _type, ...link }) => ({
        ...link,
      })),
      comments: comments.map(
        ({ type: _type, contentDoc: _contentDoc, ...comment }) => comment,
      ),
    } satisfies Backup;
  },
});
