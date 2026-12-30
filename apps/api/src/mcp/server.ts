import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { asyncDispatch } from "@will-be-done/hyperdb";
import { z } from "zod";
import { DurationMinutesSchema, TaskTimeSchema } from "../http/schemas";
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
  addComments,
  changeSchedules,
  createFolderWithProjects,
  createProjectWithTasks,
  createTasks,
  deleteComments,
  deleteFolders,
  deleteProjects,
  deleteTasks,
  moveTasks,
  updateComments,
  updateFolders,
  updateProjects,
  updateTasks,
} from "./bulk";
import { openSpace, type McpCaller, type SpaceDatabase } from "./space";
import {
  agendaMaxDays,
  renderAgenda,
  renderItems,
  renderProject,
  renderProjects,
  renderSearch,
  renderTasks,
} from "./views";

const maxBatch = 100;

const instructions = `Will Be Done is a task manager.
- Folder: groups projects in the sidebar. Folders and projects nest in one tree.
- Project: contains ordered sections; one project is the inbox.
- Section: contains tasks, notes and recurring templates.
- Daily list: the tasks scheduled for a date (YYYY-MM-DD), optionally at a time (HH:mm, no time zone).
- Stash: unscheduled tasks the user keeps at hand.
- Comment: a dated remark on a task, note or template, with one level of replies. get_items shows them.
Read with list_projects, get_project, get_agenda, search and get_items; every line carries IDs you can pass to write tools.
Write tools take arrays: put every change of one request into a single call. A batch is all or nothing.
Dates are the user's local dates; resolve "today" and "next week" yourself before calling.`;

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
  .describe("Blurred in the apps until clicked, for private tasks");

const NewTaskFields = {
  title: z.string().trim().min(1),
  content: z.string().optional().describe("Description, plain text"),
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
        "All projects with their sections and todo counts. Start here to find project and section IDs.",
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
      },
      annotations: readOnly,
    },
    ({ spaceId, projectId, sectionId, offset }) =>
      run(spaceId, (db) =>
        renderProject(
          db,
          projectId,
          sectionId === undefined
            ? undefined
            : { sectionId, offset: offset ?? 0 },
        ),
      ),
  );

  server.registerTool(
    "get_agenda",
    {
      title: "Get agenda",
      description: `Tasks scheduled on each day of a date range (at most ${agendaMaxDays} days), plus overdue todo tasks scheduled before \`from\` and the stash. Use it for any question about days, weeks or planning.`,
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
        "Full-text search over task titles and descriptions, notes and mindmap topics. Matches word prefixes.",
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
        "Full details of tasks, notes or recurring templates by ID: description, checklist items and comments.",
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
              title: z.string().trim().min(1).optional(),
              content: z.string().nullable().optional(),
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
    "move_tasks",
    {
      title: "Move tasks",
      description:
        "Move up to 100 todo tasks to the end of other sections, in one call.",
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
          await asyncDispatch(db, moveTasks({ moves }));
          return readBack(`Moved ${moves.length} tasks`, () =>
            renderTasks(
              db,
              moves.map((move) => move.id),
            ),
          );
        },
        writeCall,
      ),
  );

  server.registerTool(
    "delete_tasks",
    {
      title: "Delete tasks",
      description:
        "Move up to 100 tasks to the trash, where the user can restore them.",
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
          await asyncDispatch(db, deleteTasks({ ids }));
          return `Moved ${ids.length} tasks to the trash.`;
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
        "Comment on up to 100 tasks, notes or recurring templates in one call. replyToId answers a comment on the same item; replies are one level deep.",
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
        "Rename, change the icon of, or move up to 100 projects in one call.",
      inputSchema: {
        ...spaceIdField,
        updates: z
          .array(
            z.object({
              id: z.string(),
              title: z.string().trim().min(1).optional(),
              icon: z.string().optional().describe("An emoji"),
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
          return `Deleted ${ids.length} projects; their tasks and notes are in the trash.`;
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

  return server;
}
