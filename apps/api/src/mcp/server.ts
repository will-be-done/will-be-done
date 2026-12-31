import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { asyncDispatch } from "@will-be-done/hyperdb";
import { z } from "zod";
import {
  DurationMinutesSchema,
  ProjectColorSchema,
  RepeatRuleSchema,
  TaskTimeSchema,
} from "../http/schemas";
import {
  DatabaseAccessDeniedError,
  SpaceReadOnlyError,
} from "../services/databaseAccess";
import {
  BadRequestError,
  ConflictError,
  ResourceNotFoundError,
} from "../services/errors";
import {
  addChecklistItems,
  addComments,
  addMindmapNodes,
  changeSchedules,
  convertItems,
  createFolderWithProjects,
  createMindmapWithNodes,
  createNotes,
  createProjectWithTasks,
  createSections,
  createTasks,
  createTemplates,
  deleteChecklistItems,
  deleteComments,
  deleteFolders,
  deleteItems,
  deleteMindmapNodesOrMaps,
  deleteProjects,
  deleteSections,
  moveItems,
  reorderItems,
  restoreTrash,
  updateChecklistItems,
  updateComments,
  updateFolders,
  updateMindmapNodes,
  updateNotes,
  updateProjects,
  updateSections,
  updateTasks,
  updateTemplates,
  type ReorderedList,
} from "./bulk";
import { registerPrompts } from "./prompts";
import { openSpace, type McpCaller, type SpaceDatabase } from "./space";
import {
  agendaMaxDays,
  renderAgenda,
  itemLinesById,
  renderItemLines,
  renderItems,
  renderMindmap,
  renderProject,
  renderProjects,
  renderSearch,
  renderStash,
  renderTasks,
  renderTrash,
  trashPageMax,
} from "./views";

const maxBatch = 100;

const instructions = `Will Be Done is a task manager.
- Folder: groups projects in the sidebar. Folders and projects nest in one tree.
- Project: contains ordered sections; one project is the inbox.
- Section: contains tasks, notes and recurring templates.
- Daily list: the tasks scheduled for a date (YYYY-MM-DD), optionally at a time (HH:mm, no time zone).
- Stash: unscheduled tasks the user keeps at hand.
- Comment: a dated remark on a task, note or template, with one level of replies. get_items shows them.
- Trash: deleted tasks and notes stay there for 30 days. list_trash shows them; restore_trash brings them back.
- Recurring template: generates a task on each date of its RFC 5545 repeat rule.
- Mindmap: topics, tasks and notes in a tree around a central topic; list_projects lists maps, get_mindmap reads one.
- convert_items turns a task, note or template into another kind under a new ID; use the new ID afterwards.
Titles and descriptions are Markdown. Lines mark "description" and "N comments" when get_items has more to show.
Read with list_projects, get_project, get_agenda, search and get_items; every line carries IDs you can pass to write tools.
Write tools take arrays: put every change of one request into a single call. A batch is all or nothing.
Dates are the user's local dates; resolve "today" and "next week" yourself before calling. Pass the user's IANA time zone to get_agenda so calendar events land on the right days.`;

const spaceIdField = {
  spaceId: z
    .string()
    .optional()
    .describe("Space ID. Omit when the account has one space."),
};
const DateSchema = z.iso.date().describe("Date in YYYY-MM-DD format");
const NatureSchema = z
  .enum(["red", "green", "unknown"])
  .describe("red: must do, green: nice to do");
const SensitiveSchema = z
  .boolean()
  .describe("Blurred in the apps until clicked, for private items");

const TimeZoneSchema = z
  .string()
  .refine((zone) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  }, "Expected an IANA time zone such as Europe/Berlin")
  .describe("The user's IANA time zone, such as Europe/Berlin");

const TitleSchema = z
  .string()
  .trim()
  .min(1)
  .describe("Markdown, usually plain text");
const ContentSchema = z.string().describe("Description, Markdown");

const NewTaskFields = {
  title: TitleSchema,
  content: ContentSchema.optional(),
  nature: NatureSchema.optional(),
  sensitive: SensitiveSchema.optional(),
  durationMinutes: DurationMinutesSchema.optional(),
  date: DateSchema.optional().describe("Schedule on this date"),
  time: TaskTimeSchema.optional().describe("Time on the scheduled date"),
  stash: z.boolean().optional().describe("Also put the task in the stash"),
  checklist: z.array(z.string().min(1)).max(50).optional(),
};

const readOnly = { readOnlyHint: true, openWorldHint: false };
const writeCall = { write: true };
const write = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};

function text(value: string): CallToolResult {
  return { content: [{ type: "text", text: value }] };
}

// The write has committed by the time its result is read back. A failed read
// must not look like a failed write, or the assistant would repeat a create.
async function readBack(
  done: string,
  render: () => Promise<string>,
  ids: string[] = [],
) {
  try {
    return `${done}:\n${await render()}`;
  } catch (error) {
    console.error("MCP read-back failed", error);
    const created = ids.length ? ` (${ids.join(", ")})` : "";
    return `${done}${created}. The change is saved, but reading it back failed; do not repeat the call.`;
  }
}

async function renderList(db: SpaceDatabase, list: ReorderedList) {
  if (list.kind === "section") {
    return renderProject(db, list.projectId, {
      page: { sectionId: list.sectionId, offset: 0 },
    });
  }
  if (list.kind === "stash") return renderStash(db);
  return renderAgenda(db, {
    from: list.date,
    to: list.date,
    includeOverdue: false,
    includeStash: false,
    includeDone: false,
    includeEvents: false,
  });
}

function toolError(error: unknown): CallToolResult {
  if (
    error instanceof BadRequestError ||
    error instanceof ResourceNotFoundError ||
    error instanceof ConflictError
  ) {
    return { isError: true, content: [{ type: "text", text: error.message }] };
  }
  if (error instanceof SpaceReadOnlyError) {
    return { isError: true, content: [{ type: "text", text: error.message }] };
  }
  if (error instanceof DatabaseAccessDeniedError) {
    return {
      isError: true,
      content: [{ type: "text", text: "You do not have access to this space" }],
    };
  }
  console.error("MCP tool failed", error);
  return {
    isError: true,
    content: [{ type: "text", text: "Internal server error" }],
  };
}

export function createMcpServer(caller: McpCaller) {
  const server = new McpServer(
    { name: "will-be-done", version: "1.0.0" },
    { instructions, maxToolInputElements: 10_000 },
  );

  const run = async (
    spaceId: string | undefined,
    handler: (db: SpaceDatabase) => Promise<string>,
    { write = false }: { write?: boolean } = {},
  ): Promise<CallToolResult> => {
    try {
      return text(await handler(await openSpace(caller, spaceId, write)));
    } catch (error) {
      return toolError(error);
    }
  };

  server.registerTool(
    "list_projects",
    {
      title: "List projects",
      description:
        "All projects with their sections and todo counts, then recurring templates and mindmaps. Start here to find project, section, template and mindmap IDs.",
      inputSchema: spaceIdField,
      annotations: readOnly,
    },
    ({ spaceId }) => run(spaceId, (db) => renderProjects(db)),
  );

  server.registerTool(
    "get_project",
    {
      title: "Get project",
      description:
        "One project with every section and its todo tasks, notes and recurring templates, in display order. A long project is cut off; sectionId with offset continues one section where it says.",
      inputSchema: {
        ...spaceIdField,
        projectId: z.string(),
        sectionId: z.string().optional(),
        offset: z.number().int().min(0).optional(),
        includeDone: z
          .boolean()
          .default(false)
          .describe(
            "Also show the most recently completed tasks of each section",
          ),
      },
      annotations: readOnly,
    },
    ({ spaceId, projectId, sectionId, offset, includeDone }) =>
      run(spaceId, (db) =>
        renderProject(db, projectId, {
          includeDone,
          ...(sectionId === undefined
            ? {}
            : { page: { sectionId, offset: offset ?? 0 } }),
        }),
      ),
  );

  server.registerTool(
    "get_agenda",
    {
      title: "Get agenda",
      description: `Calendar events and tasks scheduled on each day of a date range (at most ${agendaMaxDays} days), plus overdue todo tasks scheduled before \`from\` and the stash. Use it for any question about days, weeks or planning.`,
      inputSchema: {
        ...spaceIdField,
        from: DateSchema,
        to: DateSchema,
        includeOverdue: z.boolean().default(true),
        includeStash: z.boolean().default(true),
        includeDone: z
          .boolean()
          .default(false)
          .describe("Also show completed tasks on each day"),
        includeEvents: z
          .boolean()
          .default(true)
          .describe("Show events from the user's connected calendars"),
        timeZone: TimeZoneSchema.optional(),
      },
      annotations: readOnly,
    },
    ({ spaceId, ...range }) =>
      run(spaceId, async (db) => {
        const days =
          (Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 + 1;
        if (days < 1 || days > agendaMaxDays) {
          throw new BadRequestError(
            `from..to must span 1 to ${agendaMaxDays} days`,
          );
        }
        return renderAgenda(db, range);
      }),
  );

  server.registerTool(
    "search",
    {
      title: "Search",
      description:
        "Full-text search over the titles and descriptions of tasks, notes, recurring templates and mindmap topics, and over comments. Matches word prefixes. A comment line names the item it is on.",
      inputSchema: {
        ...spaceIdField,
        query: z.string().trim().min(1),
        limit: z.number().int().min(1).max(50).default(20),
      },
      annotations: readOnly,
    },
    ({ spaceId, query, limit }) =>
      run(spaceId, (db) => renderSearch(db, query, limit)),
  );

  server.registerTool(
    "get_items",
    {
      title: "Get items",
      description:
        "Full details of tasks, notes, recurring templates or mindmap topics by ID: description, checklist items and comments.",
      inputSchema: {
        ...spaceIdField,
        ids: z.array(z.string()).min(1).max(50),
      },
      annotations: readOnly,
    },
    ({ spaceId, ids }) => run(spaceId, (db) => renderItems(db, ids)),
  );

  server.registerTool(
    "create_tasks",
    {
      title: "Create tasks",
      description:
        "Create up to 100 tasks in one call. Each one can be scheduled, stashed and given a checklist at creation. Without sectionId a task goes to the inbox.",
      inputSchema: {
        ...spaceIdField,
        tasks: z
          .array(
            z.object({
              ...NewTaskFields,
              sectionId: z.string().optional(),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: write,
    },
    ({ spaceId, tasks }) =>
      run(
        spaceId,
        async (db) => {
          const ids = await asyncDispatch(db, createTasks({ tasks }));
          return readBack(
            `Created ${ids.length} tasks`,
            () => renderTasks(db, ids),
            ids,
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "update_tasks",
    {
      title: "Update tasks",
      description:
        "Change up to 100 tasks in one call: title, description, done/todo, nature, sensitive, duration. null clears a field.",
      inputSchema: {
        ...spaceIdField,
        updates: z
          .array(
            z.object({
              id: z.string(),
              title: TitleSchema.optional(),
              content: ContentSchema.nullable().optional(),
              state: z.enum(["todo", "done"]).optional(),
              nature: NatureSchema.nullable().optional(),
              sensitive: SensitiveSchema.optional(),
              durationMinutes: DurationMinutesSchema.nullable().optional(),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, idempotentHint: true },
    },
    ({ spaceId, updates }) =>
      run(
        spaceId,
        async (db) => {
          await asyncDispatch(db, updateTasks({ updates }));
          return readBack(`Updated ${updates.length} tasks`, () =>
            renderTasks(
              db,
              updates.map((update) => update.id),
            ),
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "schedule_tasks",
    {
      title: "Schedule tasks",
      description:
        "Schedule, reschedule, unschedule, stash or unstash up to 100 tasks in one call. date: null unschedules; time: null clears the time; stash: false removes from the stash. Scheduling does not remove a task from the stash.",
      inputSchema: {
        ...spaceIdField,
        changes: z
          .array(
            z.object({
              id: z.string(),
              date: DateSchema.nullable().optional(),
              time: TaskTimeSchema.nullable().optional(),
              stash: z.boolean().optional(),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, idempotentHint: true },
    },
    ({ spaceId, changes }) =>
      run(
        spaceId,
        async (db) => {
          await asyncDispatch(db, changeSchedules({ changes }));
          return readBack(`Changed ${changes.length} tasks`, () =>
            renderTasks(
              db,
              changes.map((change) => change.id),
            ),
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "create_notes",
    {
      title: "Create notes",
      description:
        "Create up to 100 notes in one call, at the end of their sections. A note has a title and a description, but no state, schedule or checklist. Without sectionId a note goes to the inbox.",
      inputSchema: {
        ...spaceIdField,
        notes: z
          .array(
            z.object({
              title: TitleSchema,
              content: ContentSchema.optional(),
              sensitive: SensitiveSchema.optional(),
              sectionId: z.string().optional(),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: write,
    },
    ({ spaceId, notes }) =>
      run(
        spaceId,
        async (db) => {
          const ids = await asyncDispatch(db, createNotes({ notes }));
          return readBack(
            `Created ${ids.length} notes`,
            () => renderItemLines(db, ids),
            ids,
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "update_notes",
    {
      title: "Update notes",
      description:
        "Change the title, description or sensitive flag of up to 100 notes in one call. content: null clears the description.",
      inputSchema: {
        ...spaceIdField,
        updates: z
          .array(
            z.object({
              id: z.string(),
              title: TitleSchema.optional(),
              content: ContentSchema.nullable().optional(),
              sensitive: SensitiveSchema.optional(),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, idempotentHint: true },
    },
    ({ spaceId, updates }) =>
      run(
        spaceId,
        async (db) => {
          await asyncDispatch(db, updateNotes({ updates }));
          return readBack(`Updated ${updates.length} notes`, () =>
            renderItemLines(
              db,
              updates.map((update) => update.id),
            ),
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "move_items",
    {
      title: "Move items",
      description:
        "Move up to 100 tasks, notes or recurring templates to the end of other sections, in one call. Completed tasks move too, and stay sorted by completion.",
      inputSchema: {
        ...spaceIdField,
        moves: z
          .array(z.object({ id: z.string(), sectionId: z.string() }))
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, idempotentHint: true },
    },
    ({ spaceId, moves }) =>
      run(
        spaceId,
        async (db) => {
          await asyncDispatch(db, moveItems({ moves }));
          return readBack(`Moved ${moves.length} items`, () =>
            renderItemLines(
              db,
              moves.map((move) => move.id),
            ),
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "reorder_items",
    {
      title: "Reorder items",
      description:
        "Put up to 100 items at a position in one call: in their section (tasks, notes, templates), in their task's day, or in the stash. afterId: null puts it first. Completed tasks keep their completion order.",
      inputSchema: {
        ...spaceIdField,
        moves: z
          .array(
            z.object({
              id: z.string(),
              afterId: z
                .string()
                .nullable()
                .describe("The item to place it after, in the same list"),
              in: z
                .enum(["section", "day", "stash"])
                .default("section")
                .describe("day: the date the task is scheduled on"),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, idempotentHint: true },
    },
    ({ spaceId, moves }) =>
      run(
        spaceId,
        async (db) => {
          const lists = await asyncDispatch(db, reorderItems({ moves }));
          return readBack(`Reordered ${moves.length} items`, async () =>
            (await Promise.all(lists.map((list) => renderList(db, list)))).join(
              "\n\n",
            ),
          );
        },
        writeCall,
      ),
  );

  const TemplateFields = {
    time: TaskTimeSchema.describe("Time of each generated task"),
    nature: NatureSchema,
    durationMinutes: DurationMinutesSchema,
  };

  server.registerTool(
    "create_templates",
    {
      title: "Create recurring templates",
      description:
        "Create up to 100 recurring templates in one call, at the end of their sections (the inbox without sectionId). Each generates a task on every date of its repeat rule; due tasks appear from the next call.",
      inputSchema: {
        ...spaceIdField,
        templates: z
          .array(
            z.object({
              title: TitleSchema,
              content: ContentSchema.optional(),
              sectionId: z.string().optional(),
              repeatRule: RepeatRuleSchema.describe(
                "RFC 5545 recurrence rule, such as FREQ=WEEKLY;BYDAY=MO",
              ),
              time: TemplateFields.time.optional(),
              nature: TemplateFields.nature.optional(),
              durationMinutes: TemplateFields.durationMinutes.optional(),
              sensitive: SensitiveSchema.optional(),
              checklist: z.array(z.string().min(1)).max(50).optional(),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: write,
    },
    ({ spaceId, templates }) =>
      run(
        spaceId,
        async (db) => {
          const ids = await asyncDispatch(db, createTemplates({ templates }));
          return readBack(
            `Created ${ids.length} templates`,
            () => renderItemLines(db, ids),
            ids,
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "update_templates",
    {
      title: "Update recurring templates",
      description:
        "Change up to 100 recurring templates in one call: title, description, repeat rule, time, nature, duration, sensitive. null clears a field. Tasks already generated keep their values.",
      inputSchema: {
        ...spaceIdField,
        updates: z
          .array(
            z.object({
              id: z.string(),
              title: TitleSchema.optional(),
              content: ContentSchema.nullable().optional(),
              repeatRule: RepeatRuleSchema.optional(),
              time: TemplateFields.time.nullable().optional(),
              nature: TemplateFields.nature.nullable().optional(),
              durationMinutes: TemplateFields.durationMinutes
                .nullable()
                .optional(),
              sensitive: SensitiveSchema.optional(),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, idempotentHint: true },
    },
    ({ spaceId, updates }) =>
      run(
        spaceId,
        async (db) => {
          await asyncDispatch(db, updateTemplates({ updates }));
          return readBack(`Updated ${updates.length} templates`, () =>
            renderItemLines(
              db,
              updates.map((update) => update.id),
            ),
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "convert_items",
    {
      title: "Convert items",
      description:
        "Turn up to 100 tasks, notes or recurring templates into another kind, in one call. Each gets a new ID; its title, description, comments and files follow it, and a template's checklist becomes the task's and back. A task loses its schedule, stash entry and mindmap places when it becomes a template, and also its checklist when it becomes a note. A template needs repeatRule.",
      inputSchema: {
        ...spaceIdField,
        conversions: z
          .array(
            z.object({
              id: z.string(),
              to: z.enum(["task", "note", "template"]),
              repeatRule: RepeatRuleSchema.optional().describe(
                "RFC 5545 recurrence rule, such as FREQ=WEEKLY;BYDAY=MO; required for a template",
              ),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, destructiveHint: true },
    },
    ({ spaceId, conversions }) =>
      run(
        spaceId,
        async (db) => {
          const converted = await asyncDispatch(
            db,
            convertItems({ conversions }),
          );
          const newIds = converted.map((c) => c.to);
          return readBack(
            `Converted ${converted.length} items; the old IDs are gone`,
            async () => {
              const lines = await itemLinesById(db, newIds);
              return converted
                .map(
                  ({ from, to }) =>
                    `- ${from} → ${lines.get(to)?.slice(2) ?? to}`,
                )
                .join("\n");
            },
            newIds,
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "delete_items",
    {
      title: "Delete items",
      description:
        "Move up to 100 tasks or notes to the trash, where the user can restore them. Recurring templates have no trash: they are deleted for good, and the tasks they generated stay.",
      inputSchema: {
        ...spaceIdField,
        ids: z.array(z.string()).min(1).max(maxBatch),
      },
      annotations: { ...write, destructiveHint: true },
    },
    ({ spaceId, ids }) =>
      run(
        spaceId,
        async (db) => {
          const { trashed, deletedTemplates } = await asyncDispatch(
            db,
            deleteItems({ ids }),
          );
          return [
            ...(trashed > 0
              ? [
                  `Moved ${trashed} items to the trash. restore_trash with the same IDs undoes this.`,
                ]
              : []),
            ...(deletedTemplates > 0
              ? [`Deleted ${deletedTemplates} templates for good.`]
              : []),
          ].join(" ");
        },
        writeCall,
      ),
  );

  server.registerTool(
    "list_trash",
    {
      title: "List trash",
      description:
        "Deleted tasks and notes, most recently deleted first, with where they were. Items stay 30 days.",
      inputSchema: {
        ...spaceIdField,
        limit: z.number().int().min(1).max(trashPageMax).default(50),
        cursor: z
          .string()
          .optional()
          .describe("Continue where a previous list_trash said"),
      },
      annotations: readOnly,
    },
    ({ spaceId, limit, cursor }) =>
      run(spaceId, (db) =>
        renderTrash(db, { limit, ...(cursor === undefined ? {} : { cursor }) }),
      ),
  );

  server.registerTool(
    "restore_trash",
    {
      title: "Restore from trash",
      description:
        "Restore up to 100 deleted tasks or notes in one call, by the IDs they had. Each goes back to its section, or to the inbox when the section is gone, with its schedule, stash and checklist.",
      inputSchema: {
        ...spaceIdField,
        ids: z.array(z.string()).min(1).max(maxBatch),
      },
      annotations: write,
    },
    ({ spaceId, ids }) =>
      run(
        spaceId,
        async (db) => {
          await asyncDispatch(db, restoreTrash({ ids }));
          return readBack(
            `Restored ${ids.length} items`,
            () => renderItemLines(db, ids),
            ids,
          );
        },
        writeCall,
      ),
  );

  const ChecklistTextSchema = z.string().trim().min(1).describe("Markdown");
  const checklistReadBack = (db: SpaceDatabase, done: string, ids: string[]) =>
    readBack(done, () => renderItems(db, ids));

  server.registerTool(
    "add_checklist_items",
    {
      title: "Add checklist items",
      description:
        "Add up to 100 checklist items to tasks or recurring templates in one call, at the end of each checklist.",
      inputSchema: {
        ...spaceIdField,
        items: z
          .array(
            z.object({
              itemId: z.string().describe("Task or template ID"),
              text: ChecklistTextSchema,
              done: z.boolean().optional(),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: write,
    },
    ({ spaceId, items }) =>
      run(
        spaceId,
        async (db) => {
          const parentIds = await asyncDispatch(
            db,
            addChecklistItems({ items }),
          );
          return checklistReadBack(
            db,
            `Added ${items.length} checklist items`,
            parentIds,
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "update_checklist_items",
    {
      title: "Update checklist items",
      description:
        "Change the text of, check or uncheck up to 100 checklist items in one call. get_items lists their IDs.",
      inputSchema: {
        ...spaceIdField,
        updates: z
          .array(
            z.object({
              id: z.string(),
              text: ChecklistTextSchema.optional(),
              state: z.enum(["todo", "done"]).optional(),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, idempotentHint: true },
    },
    ({ spaceId, updates }) =>
      run(
        spaceId,
        async (db) => {
          const parentIds = await asyncDispatch(
            db,
            updateChecklistItems({ updates }),
          );
          return checklistReadBack(
            db,
            `Updated ${updates.length} checklist items`,
            parentIds,
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "delete_checklist_items",
    {
      title: "Delete checklist items",
      description:
        "Delete up to 100 checklist items for good. There is no trash for them.",
      inputSchema: {
        ...spaceIdField,
        ids: z.array(z.string()).min(1).max(maxBatch),
      },
      annotations: { ...write, destructiveHint: true },
    },
    ({ spaceId, ids }) =>
      run(
        spaceId,
        async (db) => {
          const parentIds = await asyncDispatch(
            db,
            deleteChecklistItems({ ids }),
          );
          return checklistReadBack(
            db,
            `Deleted ${ids.length} checklist items`,
            parentIds,
          );
        },
        writeCall,
      ),
  );

  const CommentTextSchema = z.string().trim().min(1).describe("Markdown");
  const commentRefs = (comments: { id: string; parentId: string }[]) =>
    comments.map((c) => `- comment (${c.id}) on ${c.parentId}`).join("\n");

  server.registerTool(
    "add_comments",
    {
      title: "Add comments",
      description:
        "Comment on up to 100 tasks, notes, recurring templates or mindmap topics in one call. replyToId answers a comment on the same item; replies are one level deep.",
      inputSchema: {
        ...spaceIdField,
        comments: z
          .array(
            z.object({
              itemId: z.string(),
              text: CommentTextSchema,
              replyToId: z.string().optional(),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: write,
    },
    ({ spaceId, comments }) =>
      run(
        spaceId,
        async (db) => {
          const created = await asyncDispatch(db, addComments({ comments }));
          return `Added ${created.length} comments:\n${commentRefs(created)}`;
        },
        writeCall,
      ),
  );

  server.registerTool(
    "update_comments",
    {
      title: "Update comments",
      description:
        "Replace the text of up to 100 comments in one call. They show as edited.",
      inputSchema: {
        ...spaceIdField,
        updates: z
          .array(z.object({ id: z.string(), text: CommentTextSchema }))
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, idempotentHint: true },
    },
    ({ spaceId, updates }) =>
      run(
        spaceId,
        async (db) => {
          const updated = await asyncDispatch(db, updateComments({ updates }));
          return `Updated ${updated.length} comments:\n${commentRefs(updated)}`;
        },
        writeCall,
      ),
  );

  server.registerTool(
    "delete_comments",
    {
      title: "Delete comments",
      description:
        "Delete up to 100 comments for good, with their replies. There is no trash for comments.",
      inputSchema: {
        ...spaceIdField,
        ids: z.array(z.string()).min(1).max(maxBatch),
      },
      annotations: { ...write, destructiveHint: true },
    },
    ({ spaceId, ids }) =>
      run(
        spaceId,
        async (db) => {
          await asyncDispatch(db, deleteComments({ ids }));
          return `Deleted ${ids.length} comments and their replies.`;
        },
        writeCall,
      ),
  );

  const NewProjectFields = {
    title: z.string().trim().min(1),
    icon: z.string().optional().describe("An emoji"),
    color: ProjectColorSchema.optional(),
    sections: z
      .array(
        z.object({
          title: z.string().trim().min(1),
          tasks: z.array(z.object(NewTaskFields)).max(maxBatch).optional(),
        }),
      )
      .max(20)
      .optional()
      .describe(
        "Without sections the project gets the default Week, Month and Ideas sections",
      ),
  };
  const parentIdField = z
    .string()
    .optional()
    .describe("Folder or project ID to nest under. Omit for the top level.");

  server.registerTool(
    "create_project",
    {
      title: "Create project",
      description:
        "Create a project with its sections and tasks in one call, at the top of its parent.",
      inputSchema: {
        ...spaceIdField,
        ...NewProjectFields,
        parentId: parentIdField,
      },
      annotations: write,
    },
    ({ spaceId, ...project }) =>
      run(
        spaceId,
        async (db) => {
          const projectId = await asyncDispatch(
            db,
            createProjectWithTasks({ project }),
          );
          return readBack(
            `Created project`,
            () => renderProject(db, projectId),
            [projectId],
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "create_folder",
    {
      title: "Create folder",
      description:
        "Create a folder with its projects (each with sections and tasks) in one call, at the top of its parent.",
      inputSchema: {
        ...spaceIdField,
        title: z.string().trim().min(1),
        parentId: parentIdField,
        projects: z.array(z.object(NewProjectFields)).max(20).optional(),
      },
      annotations: write,
    },
    ({ spaceId, ...folder }) =>
      run(
        spaceId,
        async (db) => {
          const folderId = await asyncDispatch(
            db,
            createFolderWithProjects({ folder }),
          );
          return readBack(`Created folder`, () => renderProjects(db), [
            folderId,
          ]);
        },
        writeCall,
      ),
  );

  const nullableParentId = z
    .string()
    .nullable()
    .optional()
    .describe(
      "Move under this folder or project, first among its children; null moves to the top level",
    );

  server.registerTool(
    "update_projects",
    {
      title: "Update projects",
      description:
        "Rename, change the icon or color of, or move up to 100 projects in one call.",
      inputSchema: {
        ...spaceIdField,
        updates: z
          .array(
            z.object({
              id: z.string(),
              title: z.string().trim().min(1).optional(),
              icon: z.string().optional().describe("An emoji"),
              color: ProjectColorSchema.nullable()
                .optional()
                .describe("A preset name or #rrggbb; null clears it"),
              parentId: nullableParentId,
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, idempotentHint: true },
    },
    ({ spaceId, updates }) =>
      run(
        spaceId,
        async (db) => {
          await asyncDispatch(db, updateProjects({ updates }));
          return readBack(`Updated ${updates.length} projects`, () =>
            renderProjects(db),
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "update_folders",
    {
      title: "Update folders",
      description: "Rename or move up to 100 folders in one call.",
      inputSchema: {
        ...spaceIdField,
        updates: z
          .array(
            z.object({
              id: z.string(),
              title: z.string().trim().min(1).optional(),
              parentId: nullableParentId,
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, idempotentHint: true },
    },
    ({ spaceId, updates }) =>
      run(
        spaceId,
        async (db) => {
          await asyncDispatch(db, updateFolders({ updates }));
          return readBack(`Updated ${updates.length} folders`, () =>
            renderProjects(db),
          );
        },
        writeCall,
      ),
  );

  const afterSectionIdField = z
    .string()
    .nullable()
    .optional()
    .describe("Place after this section of the project; null puts it first");

  server.registerTool(
    "create_sections",
    {
      title: "Create sections",
      description:
        "Add up to 100 sections to projects in one call, last unless afterSectionId says where. The inbox has one section and takes no more.",
      inputSchema: {
        ...spaceIdField,
        sections: z
          .array(
            z.object({
              projectId: z.string(),
              title: z.string().trim().min(1),
              afterSectionId: afterSectionIdField,
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: write,
    },
    ({ spaceId, sections }) =>
      run(
        spaceId,
        async (db) => {
          const ids = await asyncDispatch(db, createSections({ sections }));
          return readBack(
            `Created ${ids.length} sections`,
            () => renderProjects(db),
            ids,
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "update_sections",
    {
      title: "Update sections",
      description:
        "Rename, reorder or move up to 100 sections to other projects, with their items, in one call. A section moved to another project goes last unless afterSectionId says where. The inbox section cannot move.",
      inputSchema: {
        ...spaceIdField,
        updates: z
          .array(
            z.object({
              id: z.string(),
              title: z.string().trim().min(1).optional(),
              projectId: z.string().optional(),
              afterSectionId: afterSectionIdField,
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, idempotentHint: true },
    },
    ({ spaceId, updates }) =>
      run(
        spaceId,
        async (db) => {
          await asyncDispatch(db, updateSections({ updates }));
          return readBack(`Updated ${updates.length} sections`, () =>
            renderProjects(db),
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "delete_projects",
    {
      title: "Delete projects",
      description:
        "Delete up to 100 projects. Their tasks and notes go to the trash, where the user can restore them into the inbox. Projects nested inside move up. Refused for the inbox and for projects with recurring templates.",
      inputSchema: {
        ...spaceIdField,
        ids: z.array(z.string()).min(1).max(maxBatch),
      },
      annotations: { ...write, destructiveHint: true },
    },
    ({ spaceId, ids }) =>
      run(
        spaceId,
        async (db) => {
          await asyncDispatch(db, deleteProjects({ ids }));
          return `Deleted ${ids.length} projects; their tasks and notes are in the trash (list_trash), and restore_trash puts them in the inbox.`;
        },
        writeCall,
      ),
  );

  server.registerTool(
    "delete_sections",
    {
      title: "Delete sections",
      description:
        "Delete up to 100 sections. Their tasks and notes go to the trash, where the user can restore them into the inbox. Refused for the inbox section and for sections with recurring templates.",
      inputSchema: {
        ...spaceIdField,
        ids: z.array(z.string()).min(1).max(maxBatch),
      },
      annotations: { ...write, destructiveHint: true },
    },
    ({ spaceId, ids }) =>
      run(
        spaceId,
        async (db) => {
          await asyncDispatch(db, deleteSections({ ids }));
          return `Deleted ${ids.length} sections; their tasks and notes are in the trash (list_trash), and restore_trash puts them in the inbox.`;
        },
        writeCall,
      ),
  );

  server.registerTool(
    "delete_folders",
    {
      title: "Delete folders",
      description:
        "Delete up to 100 folders. Their projects and folders move up into their place; nothing inside is deleted.",
      inputSchema: {
        ...spaceIdField,
        ids: z.array(z.string()).min(1).max(maxBatch),
      },
      annotations: { ...write, destructiveHint: true },
    },
    ({ spaceId, ids }) =>
      run(
        spaceId,
        async (db) => {
          await asyncDispatch(db, deleteFolders({ ids }));
          return `Deleted ${ids.length} folders.`;
        },
        writeCall,
      ),
  );

  const NewNodeFields = {
    title: TitleSchema.optional().describe("A topic's text"),
    taskId: z.string().optional().describe("Place this task on the map"),
    noteId: z.string().optional().describe("Place this note on the map"),
    content: ContentSchema.optional().describe("A topic's description"),
  };
  type NodeDraft = z.infer<z.ZodObject<typeof NewNodeFields>> & {
    children?: NodeDraft[];
  };
  const NodeSchema: z.ZodType<NodeDraft> = z.lazy(() =>
    z.object({
      ...NewNodeFields,
      children: z.array(NodeSchema).max(maxBatch).optional(),
    }),
  );
  const mindmapsReadBack = (db: SpaceDatabase, done: string, ids: string[]) =>
    readBack(done, async () =>
      (await Promise.all(ids.map((id) => renderMindmap(db, id)))).join("\n\n"),
    );

  server.registerTool(
    "get_mindmap",
    {
      title: "Get mindmap",
      description:
        "A mindmap as an indented outline around its central topic. Task and note lines start with the item's ID for item tools; `node <id>` is the ID mindmap tools take. Topics' IDs are node IDs.",
      inputSchema: { ...spaceIdField, mindmapId: z.string() },
      annotations: readOnly,
    },
    ({ spaceId, mindmapId }) =>
      run(spaceId, (db) => renderMindmap(db, mindmapId)),
  );

  server.registerTool(
    "create_mindmap",
    {
      title: "Create mindmap",
      description:
        "Create a mindmap with its branches in one call. Each node is a topic (title), or places an existing task or note (taskId, noteId), with nested children.",
      inputSchema: {
        ...spaceIdField,
        title: z.string().trim().min(1).describe("The map's name, plain text"),
        nodes: z.array(NodeSchema).max(maxBatch).default([]),
      },
      annotations: write,
    },
    ({ spaceId, title, nodes }) =>
      run(
        spaceId,
        async (db) => {
          const id = await asyncDispatch(
            db,
            createMindmapWithNodes({ title, nodes }),
          );
          return mindmapsReadBack(db, "Created mindmap", [id]);
        },
        writeCall,
      ),
  );

  server.registerTool(
    "add_mindmap_nodes",
    {
      title: "Add mindmap nodes",
      description:
        "Add up to 100 topics, tasks or notes to mindmaps in one call, with nested children. parentId adds last under a node (a map ID adds a main branch); afterId adds after a sibling instead.",
      inputSchema: {
        ...spaceIdField,
        nodes: z
          .array(
            z.object({
              ...NewNodeFields,
              parentId: z.string().optional(),
              afterId: z.string().optional(),
              children: z.array(NodeSchema).max(maxBatch).optional(),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: write,
    },
    ({ spaceId, nodes }) =>
      run(
        spaceId,
        async (db) => {
          const mindmapIds = await asyncDispatch(
            db,
            addMindmapNodes({ nodes }),
          );
          return mindmapsReadBack(
            db,
            `Added ${nodes.length} nodes`,
            mindmapIds,
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "update_mindmap_nodes",
    {
      title: "Update mindmap nodes",
      description:
        "Change up to 100 mindmap nodes in one call: a topic's text, description or sensitive flag, a map's name (mindmapName on the map's ID), collapse or expand any node, or move a node with its subtree (parentId: last under that node; afterId: after that sibling). Task and note text is the item's; use update_tasks or update_notes.",
      inputSchema: {
        ...spaceIdField,
        updates: z
          .array(
            z.object({
              id: z.string().describe("Node ID"),
              title: TitleSchema.optional(),
              content: ContentSchema.nullable().optional(),
              collapsed: z.boolean().optional(),
              sensitive: SensitiveSchema.optional(),
              mindmapName: z
                .string()
                .max(500)
                .optional()
                .describe(
                  "Plain-text name of the map; only with the map's ID. Empty shows the central topic's text instead.",
                ),
              parentId: z.string().optional(),
              afterId: z.string().optional(),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, idempotentHint: true },
    },
    ({ spaceId, updates }) =>
      run(
        spaceId,
        async (db) => {
          const mindmapIds = await asyncDispatch(
            db,
            updateMindmapNodes({ updates }),
          );
          return mindmapsReadBack(
            db,
            `Updated ${updates.length} nodes`,
            mindmapIds,
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "delete_mindmap_nodes",
    {
      title: "Delete mindmap nodes",
      description:
        "Remove up to 100 mindmap nodes with everything under them, for good. Tasks and notes stay in their projects. A mindmap's ID deletes the whole map.",
      inputSchema: {
        ...spaceIdField,
        ids: z.array(z.string()).min(1).max(maxBatch),
      },
      annotations: { ...write, destructiveHint: true },
    },
    ({ spaceId, ids }) =>
      run(
        spaceId,
        async (db) => {
          const { nodes, mindmaps } = await asyncDispatch(
            db,
            deleteMindmapNodesOrMaps({ ids }),
          );
          return [
            ...(nodes > 0
              ? [`Removed ${nodes} nodes and their subtrees.`]
              : []),
            ...(mindmaps > 0 ? [`Deleted ${mindmaps} mindmaps.`] : []),
          ].join(" ");
        },
        writeCall,
      ),
  );

  registerPrompts(server);
  return server;
}
