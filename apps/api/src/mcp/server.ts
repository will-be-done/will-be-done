import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { asyncDispatch } from "@will-be-done/hyperdb";
import { z } from "zod";
import { DurationMinutesSchema, TaskTimeSchema } from "../http/schemas";
import { DatabaseAccessDeniedError } from "../services/databaseAccess";
import {
  BadRequestError,
  ConflictError,
  ResourceNotFoundError,
} from "../services/errors";
import {
  changeSchedules,
  createProjectWithTasks,
  createTasks,
  deleteTasks,
  moveTasks,
  updateTasks,
} from "./bulk";
import { openSpace, type SpaceDatabase } from "./space";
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
- Project: contains ordered sections; one project is the inbox.
- Section: contains tasks, notes and recurring templates.
- Daily list: the tasks scheduled for a date (YYYY-MM-DD), optionally at a time (HH:mm, no time zone).
- Stash: unscheduled tasks the user keeps at hand.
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

const NewTaskFields = {
  title: z.string().trim().min(1),
  content: z.string().optional().describe("Description, plain text"),
  nature: NatureSchema.optional(),
  durationMinutes: DurationMinutesSchema.optional(),
  date: DateSchema.optional().describe("Schedule on this date"),
  time: TaskTimeSchema.optional().describe("Time on the scheduled date"),
  stash: z.boolean().optional().describe("Also put the task in the stash"),
  checklist: z.array(z.string().min(1)).max(50).optional(),
};

const readOnly = { readOnlyHint: true, openWorldHint: false };
const write = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};

function text(value: string): CallToolResult {
  return { content: [{ type: "text", text: value }] };
}

function toolError(error: unknown): CallToolResult {
  if (
    error instanceof BadRequestError ||
    error instanceof ResourceNotFoundError ||
    error instanceof ConflictError
  ) {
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

export function createMcpServer(userId: string) {
  const server = new McpServer(
    { name: "will-be-done", version: "1.0.0" },
    { instructions, maxToolInputElements: 10_000 },
  );

  const run = async (
    spaceId: string | undefined,
    handler: (db: SpaceDatabase) => Promise<string>,
  ): Promise<CallToolResult> => {
    try {
      return text(await handler(await openSpace(userId, spaceId)));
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
        "One project with every section and its todo tasks, notes and recurring templates, in display order.",
      inputSchema: { ...spaceIdField, projectId: z.string() },
      annotations: readOnly,
    },
    ({ spaceId, projectId }) =>
      run(spaceId, (db) => renderProject(db, projectId)),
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
        "Full details of tasks, notes or recurring templates by ID: description and checklist items.",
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
      run(spaceId, async (db) => {
        const ids = await asyncDispatch(db, createTasks({ tasks }));
        return `Created ${ids.length} tasks:\n${await renderTasks(db, ids)}`;
      }),
  );

  server.registerTool(
    "update_tasks",
    {
      title: "Update tasks",
      description:
        "Change up to 100 tasks in one call: title, description, done/todo, nature, duration. null clears a field.",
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
              durationMinutes: DurationMinutesSchema.nullable().optional(),
            }),
          )
          .min(1)
          .max(maxBatch),
      },
      annotations: { ...write, idempotentHint: true },
    },
    ({ spaceId, updates }) =>
      run(spaceId, async (db) => {
        await asyncDispatch(db, updateTasks({ updates }));
        return `Updated ${updates.length} tasks:\n${await renderTasks(
          db,
          updates.map((update) => update.id),
        )}`;
      }),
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
      run(spaceId, async (db) => {
        await asyncDispatch(db, changeSchedules({ changes }));
        return `Changed ${changes.length} tasks:\n${await renderTasks(
          db,
          changes.map((change) => change.id),
        )}`;
      }),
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
      run(spaceId, async (db) => {
        await asyncDispatch(db, moveTasks({ moves }));
        return `Moved ${moves.length} tasks:\n${await renderTasks(
          db,
          moves.map((move) => move.id),
        )}`;
      }),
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
      run(spaceId, async (db) => {
        await asyncDispatch(db, deleteTasks({ ids }));
        return `Moved ${ids.length} tasks to the trash.`;
      }),
  );

  server.registerTool(
    "create_project",
    {
      title: "Create project",
      description:
        "Create a project with its sections and tasks in one call. Without sections the project gets the default Week, Month and Ideas sections.",
      inputSchema: {
        ...spaceIdField,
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
          .optional(),
      },
      annotations: write,
    },
    ({ spaceId, ...project }) =>
      run(spaceId, async (db) => {
        const { projectId } = await asyncDispatch(
          db,
          createProjectWithTasks({ project }),
        );
        return `Created project:\n${await renderProject(db, projectId)}`;
      }),
  );

  return server;
}
