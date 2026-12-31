import { Readable } from "node:stream";
import { z } from "zod";
import {
  isValidTaskTemplateRule,
  customProjectColorPattern,
  maxTaskDurationMinutes,
  projectColors,
  taskTimePattern,
} from "@will-be-done/slices/space";

export const RepeatRuleSchema = z
  .string()
  .trim()
  .min(1)
  .refine(isValidTaskTemplateRule, "Invalid RFC 5545 recurrence rule")
  .describe("RFC 5545 recurrence rule");

export const TaskTimeSchema = z
  .string()
  .regex(taskTimePattern, "Expected a 24-hour time in HH:mm format")
  .describe(
    "Floating wall-clock time in 24-hour HH:mm format, without a time zone",
  );

export const DurationMinutesSchema = z
  .number()
  .int()
  .min(1)
  .max(maxTaskDurationMinutes)
  .describe("Estimated duration in whole minutes");

export const ErrorResponseSchema = z
  .object({
    code: z.enum([
      "BAD_REQUEST",
      "UNAUTHORIZED",
      "FORBIDDEN",
      "NOT_FOUND",
      "CONFLICT",
      "INTERNAL_SERVER_ERROR",
    ]),
    message: z.string(),
  })
  .describe("Error response");

export const PlacementSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("first") }).strict(),
    z.object({ kind: z.literal("last") }).strict(),
    z
      .object({
        kind: z.literal("before"),
        anchorId: z
          .string()
          .min(1)
          .describe("Sibling to place the entity before"),
      })
      .strict(),
    z
      .object({
        kind: z.literal("after"),
        anchorId: z
          .string()
          .min(1)
          .describe("Sibling to place the entity after"),
      })
      .strict(),
  ])
  .describe("Position within an ordered collection");

const CreatedBySchema = z
  .string()
  .nullable()
  .describe("ID of the user who created it; null when unknown");
const CreatedByAgentSchema = z
  .string()
  .nullable()
  .describe(
    "ID of the AI assistant that created it for that user; null when a person did",
  );
export const ProjectColorSchema = z
  .union([
    z.enum(projectColors),
    // The pattern guarantees the leading "#" the type promises.
    z.string().regex(customProjectColorPattern) as z.ZodType<`#${string}`>,
  ])
  .describe(
    "Tints the project's task cards in timeline, calendar, and mindmap views: a preset name or a #rrggbb color",
  );

const ProjectTreeParentIdSchema = z
  .string()
  .nullable()
  .describe(
    "The folder or project this is nested under in the sidebar, or null at the top level. Always null for the inbox",
  );

const ProjectTreeParentIdInputSchema = z
  .string()
  .min(1)
  .nullable()
  .optional()
  .describe(
    "A folder or project (not the inbox) to nest under, or null for the top level",
  );

export const ProjectSchema = z.object({
  id: z.string().describe("Project identifier"),
  title: z.string(),
  icon: z.string(),
  color: ProjectColorSchema.nullable(),
  backgroundAttachmentId: z
    .string()
    .nullable()
    .describe(
      "Image attachment, or built-in photo (`preset:<id>`), shown behind the project's board",
    ),
  isInbox: z.boolean(),
  createdBy: CreatedBySchema,
  createdByAgent: CreatedByAgentSchema,
  parentId: ProjectTreeParentIdSchema,
  createdAt: z
    .number()
    .int()
    .nonnegative()
    .describe("Creation time as Unix milliseconds"),
});

export const ListProjectsParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
});

export const ListProjectsResponseSchema = z
  .object({
    projects: z.array(ProjectSchema),
  })
  .describe("Projects in display order");

export const ProjectParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  projectId: z.string().min(1).describe("Project identifier"),
});

export const CreateProjectBodySchema = z
  .object({
    title: z.string().trim().min(1),
    icon: z.string().optional(),
    color: ProjectColorSchema.nullable().optional(),
    backgroundAttachmentId: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe(
        "An image attachment's ID, or a built-in photo (`preset:<id>`), to show behind the board",
      ),
    parentId: ProjectTreeParentIdInputSchema,
    placement: PlacementSchema.optional().describe(
      "Position among the parent's folders and projects. Defaults to last. An anchor sets the parent, so it cannot be combined with parentId",
    ),
  })
  .strict();

export const ProjectResponseSchema = z
  .object({ project: ProjectSchema })
  .describe("Project details");

export const UpdateProjectBodySchema = z
  .object({
    title: z.string().trim().min(1).optional(),
    icon: z.string().optional(),
    color: ProjectColorSchema.nullable().optional(),
    backgroundAttachmentId: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe(
        "An image attachment's ID, a built-in photo (`preset:<id>`), or null to remove the background",
      ),
    parentId: ProjectTreeParentIdInputSchema.describe(
      "A folder or project (not the inbox) to move under as its last child, or null for the top level",
    ),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field must be provided",
  });

export const MoveProjectBodySchema = z
  .object({
    placement: PlacementSchema.describe(
      "Position among folders and projects. An anchor can be a folder or a project and sets the parent; first and last apply under parentId",
    ),
    parentId: ProjectTreeParentIdInputSchema.describe(
      "Parent for first or last placement: a folder or project, or null for the top level. Defaults to the current parent",
    ),
  })
  .strict();

export const ProjectFolderSchema = z.object({
  id: z.string().describe("Project folder identifier"),
  title: z.string(),
  parentId: ProjectTreeParentIdSchema,
  createdAt: z
    .number()
    .int()
    .nonnegative()
    .describe("Creation time as Unix milliseconds"),
});

export const ListProjectFoldersResponseSchema = z
  .object({ folders: z.array(ProjectFolderSchema) })
  .describe("Project folders in sidebar order");

export const ProjectFolderParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  folderId: z.string().min(1).describe("Project folder identifier"),
});

export const CreateProjectFolderBodySchema = z
  .object({
    title: z.string().trim().min(1),
    parentId: ProjectTreeParentIdInputSchema.describe(
      "A folder or project (not the inbox) to add the folder under as its last child. Defaults to the top level",
    ),
  })
  .strict();

export const ProjectFolderResponseSchema = z
  .object({ folder: ProjectFolderSchema })
  .describe("Project folder details");

export const UpdateProjectFolderBodySchema = z
  .object({
    title: z.string().trim().min(1).optional(),
    parentId: ProjectTreeParentIdInputSchema.describe(
      "A folder or project (not the inbox) to move under as its last child, or null for the top level",
    ),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field must be provided",
  });

export const SpaceSchema = z.object({
  id: z.string().describe("Space identifier"),
  name: z.string(),
  role: z
    .enum(["owner", "admin", "editor", "viewer"])
    .describe(
      "Your role in the space. Viewers can read but not change its content.",
    ),
  createdAt: z.string().datetime().describe("Creation time in ISO 8601 format"),
  updatedAt: z.string().datetime().describe("Update time in ISO 8601 format"),
});

export const ListSpacesResponseSchema = z
  .object({
    spaces: z.array(SpaceSchema),
  })
  .describe("Spaces the authenticated user owns or was invited to");

export const CreateSpaceBodySchema = z.object({
  name: z.string().trim().min(1).describe("Space name"),
});

export const CreateSpaceResponseSchema = z.object({
  space: SpaceSchema,
});

export const SpaceParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
});

export const DeleteSpaceParamsSchema = SpaceParamsSchema;

export const DeleteSpaceQuerySchema = z.object({
  action: z
    .enum(["delete", "leave"])
    .default("delete")
    .describe(
      "What the caller means to do. If it doesn't match their role (only the owner deletes, anyone else leaves), the request fails with 403 and changes nothing.",
    ),
});

export const UpdateSpaceBodySchema = z
  .object({
    name: z.string().trim().min(1).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field must be provided",
  });

export const SpaceResponseSchema = z
  .object({ space: SpaceSchema })
  .describe("Space details");

export const ProjectSectionsParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  projectId: z.string().min(1).describe("Project identifier"),
});

export const ProjectSectionSchema = z.object({
  id: z.string().describe("Project section identifier"),
  projectId: z.string().describe("Parent project identifier"),
  title: z.string(),
  createdBy: CreatedBySchema,
  createdByAgent: CreatedByAgentSchema,
  createdAt: z
    .number()
    .int()
    .nonnegative()
    .describe("Creation time as Unix milliseconds"),
});

export const ListProjectSectionsResponseSchema = z.object({
  sections: z.array(ProjectSectionSchema),
});

export const SectionParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  sectionId: z.string().min(1).describe("Project section identifier"),
});

export const CreateProjectSectionBodySchema = z
  .object({
    title: z.string().trim().min(1),
    placement: PlacementSchema.optional(),
  })
  .strict();

export const ProjectSectionResponseSchema = z
  .object({
    section: ProjectSectionSchema,
  })
  .describe("Project section details");

export const UpdateProjectSectionBodySchema = z
  .object({
    title: z.string().trim().min(1).optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field must be provided",
  });

export const MoveProjectSectionBodySchema = z
  .object({
    projectId: z.string().min(1),
    placement: PlacementSchema,
  })
  .strict();

export const SectionTasksParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  sectionId: z.string().min(1).describe("Project section identifier"),
});

export const TaskParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  taskId: z.string().min(1).describe("Task identifier"),
});

export const StashTaskParamsSchema = TaskParamsSchema;

export const TaskStateSchema = z.enum(["todo", "done"]);
export const TaskNatureSchema = z.enum(["red", "green", "unknown"]);
export const SensitiveSchema = z
  .boolean()
  .describe("Blurred in the apps until clicked");

export const TaskSchema = z.object({
  type: z.literal("task"),
  id: z.string().describe("Task identifier"),
  title: z.string(),
  content: z.string().optional(),
  state: TaskStateSchema,
  projectSectionId: z.string().describe("Parent project section identifier"),
  nature: TaskNatureSchema,
  sensitive: SensitiveSchema,
  createdBy: CreatedBySchema,
  createdByAgent: CreatedByAgentSchema,
  createdAt: z
    .number()
    .int()
    .nonnegative()
    .describe("Creation time as Unix milliseconds"),
  lastToggledAt: z
    .number()
    .int()
    .nonnegative()
    .describe("Last state change time as Unix milliseconds"),
  scheduledDate: z.iso
    .date()
    .nullable()
    .describe("Current schedule date, or null when the task is unscheduled"),
  scheduledTime: TaskTimeSchema.nullable().describe(
    "Time on the schedule date in HH:mm, or null when the task has no time",
  ),
  durationMinutes: DurationMinutesSchema.nullable(),
  coverAttachmentId: z
    .string()
    .nullable()
    .describe("Image attachment shown on the task card, or null for no cover"),
});

export const TaskTemplateSchema = z.object({
  type: z.literal("template"),
  id: z.string().describe("Task template identifier"),
  title: z.string(),
  content: z.string().optional(),
  projectSectionId: z.string().describe("Parent project section identifier"),
  nature: TaskNatureSchema,
  sensitive: SensitiveSchema,
  repeatRule: z.string(),
  repeatRuleDtStart: z.number().int().nonnegative(),
  time: TaskTimeSchema.nullable().describe(
    "Time given to generated tasks for daily or coarser rules",
  ),
  durationMinutes: DurationMinutesSchema.nullable(),
  createdBy: CreatedBySchema,
  createdByAgent: CreatedByAgentSchema,
  createdAt: z.number().int().nonnegative(),
  lastGeneratedAt: z.number().int().nonnegative(),
});

export const TaskTemplateParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  templateId: z.string().min(1).describe("Task template identifier"),
});

export const CreateTaskTemplateBodySchema = z
  .object({
    title: z.string().trim().min(1),
    content: z.string().nullable().optional(),
    nature: TaskNatureSchema.nullable().optional(),
    sensitive: SensitiveSchema.optional(),
    repeatRule: RepeatRuleSchema.optional(),
    repeatRuleDtStart: z.number().int().nonnegative().optional(),
    time: TaskTimeSchema.nullable().optional(),
    durationMinutes: DurationMinutesSchema.nullable().optional(),
    placement: PlacementSchema.optional(),
  })
  .strict();

export const UpdateTaskTemplateBodySchema = z
  .object({
    title: z.string().trim().min(1).optional(),
    content: z.string().nullable().optional(),
    nature: TaskNatureSchema.nullable().optional(),
    sensitive: SensitiveSchema.optional(),
    repeatRule: RepeatRuleSchema.optional(),
    repeatRuleDtStart: z.number().int().nonnegative().optional(),
    time: TaskTimeSchema.nullable().optional(),
    durationMinutes: DurationMinutesSchema.nullable().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field must be provided",
  });

export const ConvertTaskToTemplateBodySchema = z
  .object({
    title: z.string().trim().min(1).optional(),
    content: z.string().nullable().optional(),
    nature: TaskNatureSchema.nullable().optional(),
    sensitive: SensitiveSchema.optional(),
    repeatRule: RepeatRuleSchema.optional(),
    repeatRuleDtStart: z.number().int().nonnegative().optional(),
    time: TaskTimeSchema.nullable().optional(),
    durationMinutes: DurationMinutesSchema.nullable().optional(),
  })
  .strict();

export const MoveTaskTemplateBodySchema = z
  .object({
    projectSectionId: z.string().min(1),
    placement: PlacementSchema,
  })
  .strict();

export const TaskTemplateResponseSchema = z.object({
  template: TaskTemplateSchema,
});

export const NoteSchema = z.object({
  type: z.literal("note"),
  id: z.string().describe("Note identifier"),
  title: z.string(),
  content: z.string().optional(),
  projectSectionId: z.string().describe("Parent project section identifier"),
  sensitive: SensitiveSchema,
  createdBy: CreatedBySchema,
  createdByAgent: CreatedByAgentSchema,
  createdAt: z.number().int().nonnegative(),
});

export const NoteParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  noteId: z.string().min(1).describe("Note identifier"),
});

export const UpdateNoteBodySchema = z
  .object({
    title: z.string().trim().min(1).optional(),
    content: z.string().optional(),
    sensitive: SensitiveSchema.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field must be provided",
  });

export const MoveNoteBodySchema = z
  .object({
    projectSectionId: z.string().min(1),
    placement: PlacementSchema,
  })
  .strict();

export const NoteResponseSchema = z.object({
  note: NoteSchema,
});

export const ItemSchema = z.discriminatedUnion("type", [
  TaskSchema,
  TaskTemplateSchema,
  NoteSchema,
]);

export const ListSectionItemsQuerySchema = z.object({
  taskState: TaskStateSchema.optional().default("todo"),
});

export const ListSectionItemsResponseSchema = z.object({
  items: z.array(ItemSchema),
});

export const CreateTaskBodySchema = z
  .object({
    title: z.string().trim().min(1),
    content: z.string().optional(),
    nature: TaskNatureSchema.optional(),
    sensitive: SensitiveSchema.optional(),
    durationMinutes: DurationMinutesSchema.optional(),
    placement: PlacementSchema.optional(),
  })
  .strict();

export const CreateStashTaskBodySchema = CreateTaskBodySchema;

export const PutStashTaskBodySchema = z
  .object({
    placement: PlacementSchema.optional(),
  })
  .strict();

export const TaskResponseSchema = z
  .object({ task: TaskSchema })
  .describe("Task details");

export const ListStashTasksQuerySchema = z
  .object({
    state: TaskStateSchema.optional().default("todo"),
  })
  .strict();

export const ListStashTasksResponseSchema = z
  .object({
    tasks: z.array(TaskSchema),
  })
  .describe("Tasks in stash display order");

export const ListSpaceTasksQuerySchema = z
  .object({
    cursor: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

export const PaginatedTasksResponseSchema = z
  .object({
    tasks: z.array(TaskSchema),
    nextCursor: z.string().nullable(),
  })
  .describe("Page of tasks with an optional continuation cursor");

export const ScheduleTaskBodySchema = z
  .object({
    date: z.iso.date().describe("Schedule date in YYYY-MM-DD format"),
    time: TaskTimeSchema.nullable()
      .optional()
      .describe(
        "Time on the date; omit to keep the current time, null to clear",
      ),
    placement: PlacementSchema.optional(),
  })
  .strict();

export const ScheduleTaskResponseSchema = z.object({
  task: TaskSchema,
  date: z.iso.date(),
});

export const DailyListItemsParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  date: z.iso.date().describe("Daily-list date in YYYY-MM-DD format"),
});

export const DailyListItemsQuerySchema = z.object({
  state: TaskStateSchema.optional().default("todo"),
});

export const DailyListItemsResponseSchema = z.object({
  items: z.array(TaskSchema),
});

export const DailyListsRangeQuerySchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    state: TaskStateSchema.optional().default("todo"),
    cursor: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict()
  .refine(({ from, to }) => from <= to, {
    message: "from must be on or before to",
    path: ["to"],
  })
  .refine(
    ({ from, to }) =>
      Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) <=
      30 * 24 * 60 * 60 * 1000,
    {
      message: "Date range cannot exceed 30 days",
      path: ["to"],
    },
  );

export const DailyListSchema = z.object({
  date: z.iso.date(),
  items: z.array(TaskSchema),
});

export const DailyListsRangeResponseSchema = z
  .object({
    dailyLists: z.array(DailyListSchema),
    nextCursor: z.string().nullable(),
  })
  .describe(
    "Page of daily lists in ascending date order with an optional continuation cursor",
  );

export const ScheduledTasksQuerySchema = z
  .object({
    scope: z.enum(["overdue", "upcoming"]),
    relativeTo: z.iso
      .date()
      .optional()
      .describe("Boundary date; defaults to today"),
    to: z.iso
      .date()
      .optional()
      .describe("Inclusive end date for upcoming tasks"),
    cursor: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict()
  .refine(({ scope, to }) => scope === "upcoming" || to === undefined, {
    message: "to is only supported for upcoming tasks",
    path: ["to"],
  })
  .refine(({ relativeTo, to }) => !relativeTo || !to || relativeTo <= to, {
    message: "relativeTo must be on or before to",
    path: ["to"],
  });

export const UpdateTaskBodySchema = z
  .object({
    title: z.string().trim().min(1).optional(),
    content: z.string().nullable().optional(),
    state: TaskStateSchema.optional(),
    nature: TaskNatureSchema.nullable().optional(),
    sensitive: SensitiveSchema.optional(),
    scheduledTime: TaskTimeSchema.nullable()
      .optional()
      .describe(
        "Time on the current schedule date; the task must be scheduled",
      ),
    durationMinutes: DurationMinutesSchema.nullable().optional(),
    coverAttachmentId: z.string().nullable().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field must be provided",
  });

export const MoveTaskBodySchema = z
  .object({
    projectSectionId: z.string().min(1),
    placement: PlacementSchema,
  })
  .strict();

export const ChecklistParentTypeSchema = z.enum(["task", "template"]);

export const TaskChecklistParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  taskId: z.string().min(1).describe("Task identifier"),
});

export const TaskTemplateChecklistParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  templateId: z.string().min(1).describe("Task template identifier"),
});

export const ChecklistItemParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  checklistItemId: z.string().min(1).describe("Checklist item identifier"),
});

export const ChecklistItemSchema = z.object({
  type: z.literal("checklistItem"),
  id: z.string().describe("Checklist item identifier"),
  parentId: z.string().describe("Task or task-template identifier"),
  parentType: ChecklistParentTypeSchema,
  state: TaskStateSchema,
  content: z.string(),
  createdBy: CreatedBySchema,
  createdByAgent: CreatedByAgentSchema,
  createdAt: z.number().int().nonnegative(),
  checkedAt: z.number().int().nonnegative().nullable(),
});

export const ChecklistItemsResponseSchema = z.object({
  checklistItems: z.array(ChecklistItemSchema),
});

export const ChecklistItemResponseSchema = z.object({
  checklistItem: ChecklistItemSchema,
});

export const CreateChecklistItemBodySchema = z
  .object({
    content: z.string().trim().min(1),
    state: TaskStateSchema.optional(),
    placement: PlacementSchema.optional(),
  })
  .strict();

export const UpdateChecklistItemBodySchema = z
  .object({
    content: z.string().trim().min(1).optional(),
    state: TaskStateSchema.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field must be provided",
  });

export const MoveChecklistItemBodySchema = z
  .object({
    parentId: z.string().min(1),
    parentType: ChecklistParentTypeSchema,
    placement: PlacementSchema,
  })
  .strict();

export const MindmapParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  mindmapId: z.string().min(1).describe("Mindmap identifier"),
});

export const MindmapNodeParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  nodeId: z.string().min(1).describe("Mindmap node identifier"),
});

const MindmapNodeSideSchema = z
  .enum(["left", "right"])
  .describe("Side of its root a main branch sits on");

const MindmapPointSchema = z
  .object({ x: z.number(), y: z.number() })
  .strict()
  .describe(
    "A floating root's center, in map units; the central topic sits at 0, 0",
  );

export const MindmapSchema = z.object({
  type: z.literal("mindmap"),
  id: z.string().describe("Mindmap identifier"),
  title: z
    .string()
    .describe(
      "Name, plain text. Apps show the central topic's text while it is empty",
    ),
  createdBy: CreatedBySchema,
  createdByAgent: CreatedByAgentSchema,
  backgroundAttachmentId: z
    .string()
    .nullable()
    .describe(
      "Image attachment, or built-in photo (`preset:<id>`), shown behind the map",
    ),
  createdAt: z.number().int().nonnegative(),
});

export const MindmapNodeSchema = z.object({
  type: z.literal("mindmapNode"),
  id: z.string().describe("Mindmap node identifier"),
  mindmapId: z.string(),
  parentId: z
    .string()
    .nullable()
    .describe(
      "Parent node, or null for a root: the central topic, whose ID is the mindmap's, or a floating topic",
    ),
  kind: z
    .enum(["topic", "task", "note"])
    .describe("A topic owns its title; a task or note node shows that item"),
  taskId: z.string().nullable(),
  noteId: z.string().nullable(),
  title: z.string().describe("Topic text, or the task's or note's title"),
  content: z
    .string()
    .describe(
      "Markdown description: the topic's own, or the task's or note's; empty when none",
    ),
  coverAttachmentId: z
    .string()
    .nullable()
    .describe(
      "Image attachment shown on the card: the topic's own, or the task's or note's",
    ),
  side: MindmapNodeSideSchema,
  position: MindmapPointSchema.nullable().describe(
    "Set on floating topics only",
  ),
  sensitive: SensitiveSchema.describe(
    "Blurred in the apps until clicked; a task or note node shows its item's",
  ),
  collapsed: z.boolean(),
  createdBy: CreatedBySchema,
  createdByAgent: CreatedByAgentSchema,
  createdAt: z.number().int().nonnegative(),
});

export const MindmapsResponseSchema = z.object({
  mindmaps: z.array(MindmapSchema),
});

export const MindmapResponseSchema = z.object({
  mindmap: MindmapSchema,
});

export const MindmapWithNodesResponseSchema = z.object({
  mindmap: MindmapSchema,
  nodes: z
    .array(MindmapNodeSchema)
    .describe(
      "Depth-first: each parent precedes its children, and siblings are in order",
    ),
});

export const MindmapNodeResponseSchema = z.object({
  node: MindmapNodeSchema,
});

export const CreateMindmapBodySchema = z
  .object({
    title: z.string().trim().min(1),
    backgroundAttachmentId: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe(
        "An image attachment's ID, or a built-in photo (`preset:<id>`), to show behind the map",
      ),
  })
  .strict();

export const UpdateMindmapBodySchema = z
  .object({
    title: z
      .string()
      .trim()
      .optional()
      .describe("Empty clears the name, so apps show the central topic's text"),
    backgroundAttachmentId: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe(
        "An image attachment's ID, a built-in photo (`preset:<id>`), or null to remove the background",
      ),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field must be provided",
  });

export const CreateMindmapNodeBodySchema = z
  .object({
    parentId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Parent node; the central topic (the mindmap ID) or omitted for a main branch",
      ),
    placement: PlacementSchema.optional(),
    position: MindmapPointSchema.optional().describe(
      "Creates a floating topic there instead of placing it under a parent",
    ),
    side: MindmapNodeSideSchema.optional().describe(
      "Side for a main branch placed first or last; defaults to the side with fewer branches",
    ),
    title: z.string().trim().min(1).optional().describe("Creates a topic"),
    taskId: z
      .string()
      .min(1)
      .optional()
      .describe("Adds a node for a task; a task can be on several nodes"),
    noteId: z
      .string()
      .min(1)
      .optional()
      .describe("Adds a node for a note; a note can be on several nodes"),
  })
  .strict()
  .refine(
    (body) =>
      [body.title, body.taskId, body.noteId].filter((v) => v !== undefined)
        .length === 1,
    { message: "Provide exactly one of title, taskId, or noteId" },
  )
  .refine(
    (body) =>
      body.position === undefined ||
      (body.title !== undefined &&
        body.parentId === undefined &&
        body.placement === undefined),
    { message: "A position takes a title and no parentId or placement" },
  );

export const UpdateMindmapNodeBodySchema = z
  .object({
    title: z.string().trim().min(1).optional().describe("Topics only"),
    content: z
      .string()
      .optional()
      .describe("Topics only; Markdown description, empty to clear it"),
    collapsed: z.boolean().optional(),
    side: MindmapNodeSideSchema.optional(),
    coverAttachmentId: z
      .string()
      .nullable()
      .optional()
      .describe("Topics only; an image attached to the topic, or null"),
    sensitive: SensitiveSchema.optional().describe(
      "Topics other than the central topic; blurred in the apps until clicked",
    ),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "At least one field must be provided",
  });

export const MoveMindmapNodeBodySchema = z
  .object({
    parentId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "New parent node; the central topic (the mindmap ID) for a main branch",
      ),
    placement: PlacementSchema.optional().describe("Defaults to last"),
    position: MindmapPointSchema.optional().describe(
      "Floats the topic there, out of its parent",
    ),
    side: MindmapNodeSideSchema.optional(),
  })
  .strict()
  .refine(
    (body) =>
      (body.position === undefined) !== (body.parentId === undefined) &&
      (body.position === undefined || body.placement === undefined),
    { message: "Provide a parentId (and placement) or a position" },
  );

export const SearchQuerySchema = z
  .object({
    q: z
      .string()
      .min(1)
      .max(500)
      .refine((query) => query.trim().length > 0, "Enter a search query")
      .describe(
        "Words to find. Each must start a word of the result; Chinese, Japanese, Korean and Thai text matches anywhere",
      ),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const SearchResponseSchema = z
  .object({
    results: z.array(
      z.discriminatedUnion("type", [TaskSchema, NoteSchema, MindmapNodeSchema]),
    ),
  })
  .describe(
    "Tasks, notes and mindmap topics matching every word, title matches first",
  );

const AttachmentParentTypeSchema = z
  .enum(["task", "template", "note", "mindmapNode"])
  .describe(
    "Kind of item that lists the attachment; a mindmapNode must be a topic",
  );

export const AttachmentSchema = z.object({
  id: z.string().describe("Attachment identifier"),
  name: z.string().describe("File name"),
  mimeType: z.string(),
  size: z.number().int().nonnegative().describe("Size in bytes"),
  sha256: z.string().describe("Hex SHA-256 of the file content"),
  createdBy: CreatedBySchema,
  createdByAgent: CreatedByAgentSchema,
  createdAt: z
    .number()
    .int()
    .nonnegative()
    .describe("Creation time as Unix milliseconds"),
  width: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Image width in pixels, once a client has measured it"),
  height: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Image height in pixels, once a client has measured it"),
});

export const AttachmentUsageSchema = z.object({
  parentType: z
    .enum(["task", "template", "note", "mindmapNode", "background"])
    .describe(
      "Kind of item that lists the attachment, or background for a file shown behind a project, mindmap, or view",
    ),
  parentId: z.string(),
  title: z.string().describe("Item title; empty for items in the trash"),
  trashed: z.boolean().describe("Whether the item is in the trash"),
  mindmapId: z.string().optional().describe("The map of a mindmapNode"),
});

export const AttachmentWithUsagesSchema = AttachmentSchema.extend({
  usages: z.array(AttachmentUsageSchema),
});

export const AttachmentParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  attachmentId: z.string().min(1).describe("Attachment identifier"),
});

export const ListAttachmentsQuerySchema = z
  .object({
    cursor: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

export const PaginatedAttachmentsResponseSchema = z
  .object({
    attachments: z.array(AttachmentWithUsagesSchema),
    nextCursor: z.string().nullable(),
  })
  .describe("Page of attachments, newest first");

export const AttachmentResponseSchema = z
  .object({ attachment: AttachmentWithUsagesSchema })
  .describe("Attachment details and the items that list it");

export const CreatedAttachmentResponseSchema = z
  .object({ attachment: AttachmentSchema })
  .describe("Created attachment");

export const CreateAttachmentQuerySchema = z
  .object({
    name: z.string().trim().min(1).max(255).describe("File name"),
    mimeType: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Content type; defaults to application/octet-stream"),
    parentType: AttachmentParentTypeSchema.optional(),
    parentId: z.string().min(1).optional(),
  })
  .strict()
  .refine(
    (query) =>
      (query.parentType === undefined) === (query.parentId === undefined),
    { message: "parentType and parentId must be provided together" },
  );

// Raw bodies stay streams, so uploads are never held in memory; OpenAPI
// describes them as binary.
export const BinaryBodySchema = z
  .custom<Readable>(
    (value) => value instanceof Readable,
    "Expected a binary body",
  )
  .meta({ type: "string", format: "binary" });

// Streams bypass response serialization, so this only documents the payload.
export const BinaryResponseSchema = z
  .custom<Buffer | Readable>(() => true)
  .meta({ type: "string", format: "binary" });

export const ItemAttachmentSchema = z.object({
  id: z.string().describe("Item attachment identifier"),
  attachmentId: z.string(),
  parentType: AttachmentParentTypeSchema,
  parentId: z.string(),
  orderToken: z.string(),
  createdAt: z.number().int().nonnegative(),
  attachment: AttachmentSchema,
});

export const ListItemAttachmentsQuerySchema = z
  .object({
    parentType: AttachmentParentTypeSchema,
    parentId: z.string().min(1),
  })
  .strict();

export const ItemAttachmentsResponseSchema = z
  .object({ itemAttachments: z.array(ItemAttachmentSchema) })
  .describe("An item's attachments in display order");

export const CreateItemAttachmentBodySchema = z
  .object({
    attachmentId: z.string().min(1),
    parentType: AttachmentParentTypeSchema,
    parentId: z.string().min(1),
  })
  .strict();

export const ItemAttachmentResponseSchema = z
  .object({ itemAttachment: ItemAttachmentSchema })
  .describe("Item attachment");

export const ItemAttachmentParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  itemAttachmentId: z.string().min(1).describe("Item attachment identifier"),
});

const CommentParentTypeSchema = z
  .enum(["task", "template", "note", "mindmapNode"])
  .describe("Kind of item the comment is on; a mindmapNode must be a topic");

export const CommentSchema = z.object({
  id: z.string().describe("Comment identifier"),
  parentType: CommentParentTypeSchema,
  parentId: z.string(),
  content: z.string().describe("Comment text as Markdown"),
  replyToId: z
    .string()
    .nullable()
    .describe("The top-level comment this replies to; null on a top-level one"),
  createdBy: CreatedBySchema,
  createdAt: z
    .number()
    .int()
    .nonnegative()
    .describe("Creation time as Unix milliseconds"),
  editedAt: z
    .number()
    .int()
    .nonnegative()
    .nullable()
    .describe("Last text change as Unix milliseconds; null if never edited"),
});

export const CommentParamsSchema = z.object({
  spaceId: z.string().min(1).describe("Space identifier"),
  commentId: z.string().min(1).describe("Comment identifier"),
});

export const ListCommentsQuerySchema = z
  .object({
    parentType: CommentParentTypeSchema,
    parentId: z.string().min(1),
  })
  .strict();

export const CommentsResponseSchema = z
  .object({ comments: z.array(CommentSchema) })
  .describe("An item's comments, oldest first");

export const CommentResponseSchema = z.object({ comment: CommentSchema });

export const CreateCommentBodySchema = z
  .object({
    parentType: CommentParentTypeSchema,
    parentId: z.string().min(1),
    content: z.string().trim().min(1).describe("Comment text as Markdown"),
    replyToId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Comment on the same item to reply to; a reply to a reply joins its thread",
      ),
  })
  .strict();

export const UpdateCommentBodySchema = z
  .object({
    content: z.string().trim().min(1).describe("Comment text as Markdown"),
  })
  .strict();
