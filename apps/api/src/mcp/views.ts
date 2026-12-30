import { selectAsync, selectFrom, v } from "@will-be-done/hyperdb";
import {
  agentProfiles,
  allProjects,
  checklistItemsTable,
  commentParentType,
  commentsTable,
  dailyDateFormat,
  dailyEntriesByDailyListIds,
  dailyListsInDateRange,
  decodeTrashedTask,
  listScheduledTasks,
  memberProfiles,
  noteType,
  notesTable,
  projectById,
  projectSectionTaskStatsTable,
  projectSectionsByProjectIds,
  projectSectionsTable,
  projectsTable,
  projectTree,
  projectTreeNodeOf,
  searchSpace,
  stashEntriesTable,
  taskTemplatesTable,
  taskTemplateType,
  taskType,
  tasksByIds,
  tasksTable,
  trashedTasksTable,
  type ChecklistItem,
  type Comment,
  type CommentParentType,
  type Note,
  type ProjectTreeNode,
  type StashEntry,
  type Task,
  type TaskTemplate,
} from "@will-be-done/slices/space";
import { richTextMarkdownToPlainText } from "@will-be-done/slices/common";
import { getCurrentUser, type Creator } from "@will-be-done/slices/traits";
import { parse } from "date-fns";
import { selector } from "../builders";
import { getTaskSchedules, type TaskSchedule } from "../services/tasks";
import { BadRequestError, ResourceNotFoundError } from "../services/errors";
import type { SpaceDatabase } from "./space";

const projectViewItemLimit = 500;
const agendaListLimit = 100;
const doneTasksPerSection = 20;
export const trashPageMax = 100;
export const agendaMaxDays = 62;

const idsArg = { ids: v.array(v.string()) };

const sectionTaskStatsByIds = selector({
  name: "mcpSectionTaskStatsByIds",
  args: idsArg,
  handler: function* ({ ids }) {
    if (ids.length === 0) return [];
    return yield* selectFrom(projectSectionTaskStatsTable, "byId").where((q) =>
      ids.map((id) => q.eq("id", id)),
    );
  },
});

const sectionsWithProjectsByIds = selector({
  name: "mcpSectionsWithProjectsByIds",
  args: idsArg,
  handler: function* ({ ids }) {
    if (ids.length === 0) return { sections: [], projects: [] };
    const sections = yield* selectFrom(projectSectionsTable, "byId").where(
      (q) => ids.map((id) => q.eq("id", id)),
    );
    const projectIds = [...new Set(sections.map((s) => s.projectId))];
    const projects =
      projectIds.length === 0
        ? []
        : yield* selectFrom(projectsTable, "byId").where((q) =>
            projectIds.map((id) => q.eq("id", id)),
          );
    return { sections, projects };
  },
});

const todoItemsOfSections = selector({
  name: "mcpTodoItemsOfSections",
  args: idsArg,
  handler: function* ({ ids }) {
    if (ids.length === 0) return { tasks: [], templates: [], notes: [] };
    const tasks = yield* selectFrom(
      tasksTable,
      "byProjectSectionIdOrderStates",
    ).where((q) =>
      ids.map((id) => q.eq("projectSectionId", id).eq("state", "todo")),
    );
    const templates = yield* selectFrom(
      taskTemplatesTable,
      "byProjectSectionIdOrderStates",
    ).where((q) => ids.map((id) => q.eq("projectSectionId", id)));
    const notes = yield* selectFrom(
      notesTable,
      "byProjectSectionIdOrder",
    ).where((q) => ids.map((id) => q.eq("projectSectionId", id)));
    return { tasks, templates, notes };
  },
});

// A project has few sections, so one bounded read per section is fine.
const recentlyDoneOfSections = selector({
  name: "mcpRecentlyDoneOfSections",
  args: { ids: v.array(v.string()), limit: v.number() },
  handler: function* ({ ids, limit }) {
    const tasks: Task[] = [];
    for (const id of ids) {
      tasks.push(
        ...(yield* selectFrom(tasksTable, "byProjectSectionIdStatesToggledAt")
          .where((q) => q.eq("projectSectionId", id).eq("state", "done"))
          .order("desc")
          .limit(limit)),
      );
    }
    return tasks;
  },
});

export const trashPage = selector({
  name: "mcpTrashPage",
  args: {
    limit: v.number(),
    cursor: v.union(
      v.object({ trashedAt: v.number(), id: v.string() }),
      v.null(),
    ),
  },
  handler: function* ({ limit, cursor }) {
    const query = selectFrom(trashedTasksTable, "byTrashedAtId");
    const rows = cursor
      ? yield* query
          .where((q) => [
            q.lt("trashedAt", cursor.trashedAt),
            q.eq("trashedAt", cursor.trashedAt).lt("id", cursor.id),
          ])
          .order("desc")
          .limit(limit + 1)
      : yield* query.order("desc").limit(limit + 1);
    return rows.map(decodeTrashedTask);
  },
});

const checklistItemsOfParents = selector({
  name: "mcpChecklistItemsOfParents",
  args: { taskIds: v.array(v.string()), templateIds: v.array(v.string()) },
  handler: function* ({ taskIds, templateIds }) {
    if (taskIds.length + templateIds.length === 0) return [];
    return yield* selectFrom(checklistItemsTable, "byParentOrder").where(
      (q) => [
        ...taskIds.map((id) => q.eq("parentType", taskType).eq("parentId", id)),
        ...templateIds.map((id) =>
          q.eq("parentType", taskTemplateType).eq("parentId", id),
        ),
      ],
    );
  },
});

// The first todo tasks of the stash in its order, reading entries page by page
// so a large stash is not read whole. hasMore says whether more todo tasks may
// follow.
export const stashTodoPage = selector({
  name: "mcpStashTodoPage",
  args: { limit: v.number() },
  handler: function* ({ limit }) {
    const pageSize = 200;
    const found: Task[] = [];
    // Entries can share an orderToken, so the next page starts at the last
    // token again and skips the entries already read there.
    let cursor: string | null = null;
    let readAtCursor = new Set<string>();
    for (;;) {
      const token: string | null = cursor;
      const query = selectFrom(stashEntriesTable, "byTokenOrdered");
      const requested = pageSize + readAtCursor.size;
      const page: StashEntry[] =
        token === null
          ? yield* query.limit(requested)
          : yield* query
              .where((q) => q.gte("orderToken", token))
              .limit(requested);
      const entries = page.filter((entry) => !readAtCursor.has(entry.id));
      if (entries.length === 0) return { tasks: found, hasMore: false };
      const tasks = yield* selectFrom(tasksTable, "byId").where((q) =>
        entries.map((entry) => q.eq("id", entry.taskId)),
      );
      const byId = new Map(tasks.map((task) => [task.id, task]));
      for (const entry of entries) {
        const task = byId.get(entry.taskId);
        if (task?.state !== "todo") continue;
        if (found.length === limit) return { tasks: found, hasMore: true };
        found.push(task);
      }
      if (page.length < requested) return { tasks: found, hasMore: false };
      const last = entries.at(-1)!.orderToken;
      if (last !== cursor) readAtCursor = new Set();
      for (const entry of entries) {
        if (entry.orderToken === last) readAtCursor.add(entry.id);
      }
      cursor = last;
    }
  },
});

const stashedTaskIds = selector({
  name: "mcpStashedTaskIds",
  args: idsArg,
  handler: function* ({ ids }) {
    if (ids.length === 0) return [];
    const entries = yield* selectFrom(stashEntriesTable, "byTaskId").where(
      (q) => ids.map((id) => q.eq("taskId", id)),
    );
    return entries.map((entry) => entry.taskId);
  },
});

const itemsByIds = selector({
  name: "mcpItemsByIds",
  args: idsArg,
  handler: function* ({ ids }) {
    if (ids.length === 0) return { tasks: [], templates: [], notes: [] };
    const tasks = yield* selectFrom(tasksTable, "byId").where((q) =>
      ids.map((id) => q.eq("id", id)),
    );
    const templates = yield* selectFrom(taskTemplatesTable, "byId").where((q) =>
      ids.map((id) => q.eq("id", id)),
    );
    const notes = yield* selectFrom(notesTable, "byId").where((q) =>
      ids.map((id) => q.eq("id", id)),
    );
    return { tasks, templates, notes };
  },
});

// Every comment of a bounded set of items, oldest first per item. A reply whose
// comment is gone is left out, as in the apps.
const commentsOfItems = selector({
  name: "mcpCommentsOfItems",
  args: {
    items: v.array(
      v.object({ parentType: commentParentType, parentId: v.string() }),
    ),
  },
  handler: function* ({ items }) {
    if (items.length === 0) return [];
    const comments = yield* selectFrom(
      commentsTable,
      "byParentCreatedAt",
    ).where((q) =>
      items.map((item) =>
        q.eq("parentType", item.parentType).eq("parentId", item.parentId),
      ),
    );
    const topLevel = new Set(
      comments.filter((c) => c.replyToId === undefined).map((c) => c.id),
    );
    return comments.filter(
      (c) => c.replyToId === undefined || topLevel.has(c.replyToId),
    );
  },
});

// Who made each item, for shared spaces. Both profile tables hold one row per
// member or agent, so they are small.
const creatorNames = selector({
  name: "mcpCreatorNames",
  args: {},
  handler: function* () {
    const caller = yield* getCurrentUser();
    return {
      callerId: caller?.userId,
      callerAgentId: caller?.agentId,
      members: yield* memberProfiles({}),
      agents: yield* agentProfiles({}),
    };
  },
});

interface Creators {
  callerId: string | undefined;
  callerAgentId: string | undefined;
  emails: Map<string, string>;
  agents: Map<string, string>;
}

async function loadCreators(db: SpaceDatabase): Promise<Creators> {
  const { callerId, callerAgentId, members, agents } = await selectAsync(db, {
    selector: creatorNames,
    args: {},
  });
  return {
    callerId,
    callerAgentId,
    emails: new Map(members.map((member) => [member.id, member.email])),
    agents: new Map(agents.map((agent) => [agent.id, agent.name])),
  };
}

// The caller and its own agent are left out, so what the assistant made itself
// costs no tokens.
function creatorParts(row: Creator, creators: Creators) {
  const parts: string[] = [];
  if (row.createdBy !== undefined && row.createdBy !== creators.callerId) {
    parts.push(`by ${creators.emails.get(row.createdBy) ?? "another member"}`);
  }
  if (
    row.createdByAgent !== undefined &&
    row.createdByAgent !== creators.callerAgentId
  ) {
    parts.push(
      `via ${creators.agents.get(row.createdByAgent) ?? "an AI assistant"}`,
    );
  }
  return parts;
}

// In a thread it matters who answered, so the calling assistant is named too.
function commentAuthorParts(comment: Comment, creators: Creators) {
  const parts = creatorParts(comment, creators);
  if (
    comment.createdByAgent !== undefined &&
    comment.createdByAgent === creators.callerAgentId
  ) {
    parts.push("via you");
  }
  return parts;
}

function withCreator(line: string, row: Creator, creators: Creators) {
  return [line, ...creatorParts(row, creators)].join(" · ");
}

function oneLine(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

// Titles are stored as Markdown; a model reads them best without escapes.
function itemTitle(markdown: string) {
  const plain = oneLine(richTextMarkdownToPlainText(markdown, "title"));
  return plain || (markdown.trim() ? "[image]" : "");
}

function utcMinute(timestamp: number) {
  return `${new Date(timestamp).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function weekday(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    timeZone: "UTC",
  });
}

type CommentedItem = { parentType: CommentParentType; parentId: string };

// Everything an item line shows besides the item itself, loaded in batches.
interface TaskContext {
  schedules: Map<string, TaskSchedule | null>;
  stashed: Set<string>;
  checklist: Map<string, { done: number; total: number }>;
  comments: Map<string, number>;
  locations: Map<string, string>;
  creators: Creators;
}

async function loadTaskContext(
  db: SpaceDatabase,
  tasks: Task[],
  {
    withLocations,
    commented = [],
  }: {
    withLocations: boolean;
    // Notes and templates whose lines show a comment count too.
    commented?: CommentedItem[];
  },
): Promise<TaskContext> {
  const ids = tasks.map((task) => task.id);
  const [schedules, stashed, checklistItems, comments, creators] =
    await Promise.all([
      getTaskSchedules(db, ids),
      selectAsync(db, { selector: stashedTaskIds, args: { ids } }),
      selectAsync(db, {
        selector: checklistItemsOfParents,
        args: { taskIds: ids, templateIds: [] },
      }),
      selectAsync(db, {
        selector: commentsOfItems,
        args: {
          items: [...tasks.map(commentedAs(taskType)), ...commented],
        },
      }),
      loadCreators(db),
    ]);

  const checklist = new Map<string, { done: number; total: number }>();
  for (const item of checklistItems) {
    const counts = checklist.get(item.parentId) ?? { done: 0, total: 0 };
    counts.total += 1;
    if (item.state === "done") counts.done += 1;
    checklist.set(item.parentId, counts);
  }
  const commentCounts = new Map<string, number>();
  for (const comment of comments) {
    commentCounts.set(
      comment.parentId,
      (commentCounts.get(comment.parentId) ?? 0) + 1,
    );
  }

  const locations = withLocations
    ? await loadLocations(db, [
        ...new Set(tasks.map((task) => task.projectSectionId)),
      ])
    : new Map<string, string>();

  return {
    schedules,
    stashed: new Set(stashed),
    checklist,
    comments: commentCounts,
    locations,
    creators,
  };
}

async function loadLocations(db: SpaceDatabase, sectionIds: string[]) {
  const { sections, projects } = await selectAsync(db, {
    selector: sectionsWithProjectsByIds,
    args: { ids: sectionIds },
  });
  const projectTitle = new Map(projects.map((p) => [p.id, p.title]));
  return new Map(
    sections.map((section) => {
      const project = projectTitle.get(section.projectId) ?? "?";
      return [
        section.id,
        project === section.title ? project : `${project} / ${section.title}`,
      ];
    }),
  );
}

// Tell the model when get_items has more to show for an item.
function detailParts(
  item: { id: string; content?: string },
  context: TaskContext,
) {
  const parts: string[] = [];
  if (item.content?.trim()) parts.push("description");
  const comments = context.comments.get(item.id);
  if (comments)
    parts.push(comments === 1 ? "1 comment" : `${comments} comments`);
  return parts;
}

function taskLine(
  task: Task,
  context: TaskContext,
  { details = true }: { details?: boolean } = {},
) {
  const parts = [
    `- [${task.state === "done" ? "x" : " "}] ${itemTitle(task.title)} (${task.id})`,
  ];
  const schedule = context.schedules.get(task.id);
  if (schedule) {
    parts.push(
      schedule.time ? `${schedule.date} ${schedule.time}` : schedule.date,
    );
  }
  if (context.stashed.has(task.id)) parts.push("stash");
  if (task.nature && task.nature !== "unknown") parts.push(task.nature);
  if (task.sensitive) parts.push("sensitive");
  if (task.durationMinutes) parts.push(`${task.durationMinutes}m`);
  const checklist = context.checklist.get(task.id);
  if (checklist) parts.push(`checklist ${checklist.done}/${checklist.total}`);
  if (details) parts.push(...detailParts(task, context));
  if (task.templateId) parts.push(`from template (${task.templateId})`);
  if (task.state === "done")
    parts.push(`done ${utcMinute(task.lastToggledAt)}`);
  const location = context.locations.get(task.projectSectionId);
  if (location) parts.push(`in ${location}`);
  parts.push(...creatorParts(task, context.creators));
  return parts.join(" · ");
}

function noteLine(
  note: Note,
  context: TaskContext,
  location: string | undefined,
) {
  return [
    `- note: ${itemTitle(note.title)} (${note.id})`,
    ...detailParts(note, context),
    ...(location ? [`in ${location}`] : []),
    ...creatorParts(note, context.creators),
  ].join(" · ");
}

function templateLine(
  template: TaskTemplate,
  context: TaskContext,
  location?: string,
) {
  return [
    `- template: ${itemTitle(template.title)} (${template.id})`,
    `repeats ${template.repeatRule}`,
    ...detailParts(template, context),
    ...(location ? [`in ${location}`] : []),
    ...creatorParts(template, context.creators),
  ].join(" · ");
}

const commentedAs =
  (parentType: CommentParentType) =>
  ({ id }: { id: string }): CommentedItem => ({ parentType, parentId: id });

function moreLine(hidden: number, hint: string) {
  return hidden > 0 ? [`- …${hidden} more (${hint})`] : [];
}

export async function renderTasks(db: SpaceDatabase, taskIds: string[]) {
  const tasks = await selectAsync(db, {
    selector: tasksByIds,
    args: { ids: taskIds },
  });
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const ordered = taskIds.flatMap((id) => byId.get(id) ?? []);
  const context = await loadTaskContext(db, ordered, { withLocations: true });
  return ordered.map((task) => taskLine(task, context)).join("\n");
}

export async function renderProjects(db: SpaceDatabase) {
  const [projects, tree] = await Promise.all([
    selectAsync(db, { selector: allProjects, args: {} }),
    selectAsync(db, { selector: projectTree, args: {} }),
  ]);
  const sections = await selectAsync(db, {
    selector: projectSectionsByProjectIds,
    args: { projectIds: projects.map((project) => project.id) },
  });
  const stats = await selectAsync(db, {
    selector: sectionTaskStatsByIds,
    args: { ids: sections.map((section) => section.id) },
  });
  const todoBySection = new Map(stats.map((stat) => [stat.id, stat.todo]));

  const lines = ["Folders and projects (todo counts):"];
  const pushProject = (project: (typeof projects)[number], indent: string) => {
    const projectSections = sections.filter(
      (section) => section.projectId === project.id,
    );
    const todo = projectSections.reduce(
      (sum, section) => sum + (todoBySection.get(section.id) ?? 0),
      0,
    );
    lines.push(
      `${indent}- ${project.icon ? `${project.icon} ` : ""}${project.title} (${project.id})${project.isInbox ? " [inbox]" : ""} · ${todo} todo`,
    );
    for (const section of projectSections) {
      lines.push(
        `${indent}  - section: ${section.title} (${section.id}) · ${todoBySection.get(section.id) ?? 0}`,
      );
    }
  };
  const pushNodes = (nodes: ProjectTreeNode[], indent: string) => {
    for (const node of nodes) {
      if (node.kind === "project") {
        pushProject(node.project, indent);
      } else {
        const folder = projectTreeNodeOf(node);
        lines.push(`${indent}- folder: ${folder.title} (${folder.id})`);
      }
      pushNodes(node.children, `${indent}  `);
    }
  };
  for (const inbox of projects.filter((project) => project.isInbox)) {
    pushProject(inbox, "");
  }
  pushNodes(tree, "");
  return lines.join("\n");
}

// A page continues one section of a project view cut by its item cap.
export async function renderProject(
  db: SpaceDatabase,
  projectId: string,
  {
    page,
    includeDone = false,
  }: {
    page?: { sectionId: string; offset: number };
    includeDone?: boolean;
  } = {},
) {
  const project = await selectAsync(db, {
    selector: projectById,
    args: { id: projectId },
  });
  if (!project) throw new ResourceNotFoundError("Project");
  const sections = (
    await selectAsync(db, {
      selector: projectSectionsByProjectIds,
      args: { projectIds: [projectId] },
    })
  ).filter((section) => !page || section.id === page.sectionId);
  if (page && sections.length === 0) {
    throw new ResourceNotFoundError("Section");
  }
  const sectionIds = sections.map((section) => section.id);
  // A page continues the todo rows, which come before the done block.
  const withDone = includeDone && !page;
  const [{ tasks, templates, notes }, doneTasks, stats] = await Promise.all([
    selectAsync(db, {
      selector: todoItemsOfSections,
      args: { ids: sectionIds },
    }),
    withDone
      ? selectAsync(db, {
          selector: recentlyDoneOfSections,
          args: { ids: sectionIds, limit: doneTasksPerSection },
        })
      : Promise.resolve([]),
    withDone
      ? selectAsync(db, {
          selector: sectionTaskStatsByIds,
          args: { ids: sectionIds },
        })
      : Promise.resolve([]),
  ]);
  const context = await loadTaskContext(db, [...tasks, ...doneTasks], {
    withLocations: false,
    commented: [
      ...templates.map(commentedAs(taskTemplateType)),
      ...notes.map(commentedAs(noteType)),
    ],
  });

  type Row = { orderToken: string; line: string };
  const rowsBySection = new Map<string, Row[]>();
  const push = (sectionId: string, row: Row) => {
    const rows = rowsBySection.get(sectionId);
    if (rows) rows.push(row);
    else rowsBySection.set(sectionId, [row]);
  };
  for (const task of tasks) {
    push(task.projectSectionId, {
      orderToken: task.orderToken,
      line: taskLine(task, context),
    });
  }
  for (const template of templates) {
    push(template.projectSectionId, {
      orderToken: template.orderToken,
      line: templateLine(template, context),
    });
  }
  for (const note of notes) {
    push(note.projectSectionId, {
      orderToken: note.orderToken,
      line: noteLine(note, context, undefined),
    });
  }
  const doneCount = new Map(stats.map((stat) => [stat.id, stat.done]));

  const lines = [
    `# ${project.title} (${project.id})${project.isInbox ? " [inbox]" : ""}`,
  ];
  let budget = projectViewItemLimit;
  for (const section of sections) {
    const rows = (rowsBySection.get(section.id) ?? []).sort((a, b) =>
      a.orderToken < b.orderToken ? -1 : a.orderToken > b.orderToken ? 1 : 0,
    );
    lines.push(`## ${section.title} (${section.id}) · ${rows.length} items`);
    const start = page?.offset ?? 0;
    const shown = rows.slice(start, start + Math.max(budget, 0));
    budget -= shown.length;
    lines.push(...shown.map((row) => row.line));
    lines.push(
      ...moreLine(
        rows.length - start - shown.length,
        `get_project with sectionId ${section.id} and offset ${start + shown.length}`,
      ),
    );
    if (!withDone) continue;
    const done = doneTasks.filter(
      (task) => task.projectSectionId === section.id,
    );
    const total = doneCount.get(section.id) ?? done.length;
    if (total === 0) continue;
    lines.push(`done, latest first · ${total}:`);
    lines.push(...done.map((task) => taskLine(task, context)));
    lines.push(
      ...moreLine(total - done.length, "older done tasks: search to find one"),
    );
  }
  return lines.join("\n");
}

export async function renderAgenda(
  db: SpaceDatabase,
  {
    from,
    to,
    includeOverdue,
    includeStash,
    includeDone,
  }: {
    from: string;
    to: string;
    includeOverdue: boolean;
    includeStash: boolean;
    includeDone: boolean;
  },
) {
  const dailyLists = await selectAsync(db, {
    selector: dailyListsInDateRange,
    args: {
      from,
      to,
      cursorDate: null,
      cursorId: null,
      limit: agendaMaxDays + 1,
    },
  });
  const entries = await selectAsync(db, {
    selector: dailyEntriesByDailyListIds,
    args: { dailyListIds: dailyLists.map((list) => list.id) },
  });
  const dayTasks = (
    await selectAsync(db, {
      selector: tasksByIds,
      args: { ids: entries.map((entry) => entry.taskId) },
    })
  ).filter((task) => includeDone || task.state === "todo");

  const overdue = includeOverdue
    ? await selectAsync(db, {
        selector: listScheduledTasks,
        args: {
          fromInclusive: Number.MIN_SAFE_INTEGER,
          toExclusive: parse(from, dailyDateFormat, new Date()).getTime(),
          cursorScheduledAt: null,
          cursorId: null,
          limit: agendaListLimit,
        },
      })
    : { items: [], nextCursor: null };
  const stash = includeStash
    ? await selectAsync(db, {
        selector: stashTodoPage,
        args: { limit: agendaListLimit },
      })
    : { tasks: [], hasMore: false };

  const shownStash = stash.tasks;
  const overdueTasks = overdue.items.map((row) => row.task);
  const context = await loadTaskContext(
    db,
    [...overdueTasks, ...dayTasks, ...shownStash],
    { withLocations: true },
  );

  const lines: string[] = [];
  if (includeOverdue) {
    lines.push(`## Overdue (scheduled before ${from})`);
    lines.push(...overdueTasks.map((task) => taskLine(task, context)));
    if (overdue.nextCursor) {
      lines.push(
        `- …more overdue tasks (call again with a later \`from\` or reschedule these to see the rest)`,
      );
    }
    if (overdueTasks.length === 0) lines.push("- none");
  }

  const taskById = new Map(dayTasks.map((task) => [task.id, task]));
  const listByDate = new Map(dailyLists.map((list) => [list.date, list]));
  for (
    let day = new Date(`${from}T00:00:00Z`);
    day <= new Date(`${to}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() + 1)
  ) {
    const date = day.toISOString().slice(0, 10);
    const list = listByDate.get(date);
    const tasks = list
      ? entries
          .filter((entry) => entry.dailyListId === list.id)
          .flatMap((entry) => taskById.get(entry.taskId) ?? [])
      : [];
    lines.push(`## ${date} ${weekday(date)}${tasks.length ? "" : " · free"}`);
    lines.push(...tasks.map((task) => taskLine(task, context)));
  }

  if (includeStash) {
    lines.push("## Stash");
    lines.push(...shownStash.map((task) => taskLine(task, context)));
    if (stash.hasMore) {
      lines.push(
        `- …more stash tasks after the first ${agendaListLimit} (use search to find one)`,
      );
    }
    if (shownStash.length === 0) lines.push("- none");
  }
  return lines.join("\n");
}

export async function renderSearch(
  db: SpaceDatabase,
  query: string,
  limit: number,
) {
  const hits = await selectAsync(db, {
    selector: searchSpace,
    args: { query, limit },
  });
  const tasks = hits.flatMap((hit) => (hit.type === "task" ? [hit.task] : []));
  const notes = hits.flatMap((hit) => (hit.type === "note" ? [hit.note] : []));
  const context = await loadTaskContext(db, tasks, {
    withLocations: true,
    commented: notes.map(commentedAs(noteType)),
  });
  const noteLocations = await loadLocations(
    db,
    notes.map((note) => note.projectSectionId),
  );
  if (hits.length === 0) return "No matches.";
  const lines = hits
    .map((hit) => {
      if (hit.type === "task") return taskLine(hit.task, context);
      if (hit.type === "note") {
        return noteLine(
          hit.note,
          context,
          noteLocations.get(hit.note.projectSectionId),
        );
      }
      return `- mindmap topic: ${itemTitle(hit.node.title)} (${hit.node.id}) · mindmap ${hit.node.mindmapId}`;
    })
    .join("\n");
  // Search keeps only the best matches, so a full page may hide more.
  return hits.length < limit
    ? lines
    : `${lines}\n- …there may be more matches (raise limit, at most 50, or narrow the query)`;
}

function checklistLines(items: ChecklistItem[]) {
  if (items.length === 0) return [];
  return [
    "checklist:",
    ...items.map(
      (item) =>
        `- [${item.state === "done" ? "x" : " "}] ${itemTitle(item.content)} (${item.id})`,
    ),
  ];
}

function indent(text: string, by: string) {
  return text
    .trim()
    .split("\n")
    .map((line) => (line ? by + line : line));
}

function commentLines(comments: Comment[], creators: Creators) {
  if (comments.length === 0) return [];
  const head = (comment: Comment, label: string) =>
    [
      `${label} (${comment.id})`,
      utcMinute(comment.createdAt),
      ...commentAuthorParts(comment, creators),
      ...(comment.editedAt === undefined ? [] : ["edited"]),
    ].join(" · ");
  const lines = ["comments:"];
  for (const comment of comments) {
    if (comment.replyToId !== undefined) continue;
    lines.push(
      `- ${head(comment, "comment")}`,
      ...indent(comment.content, "  "),
    );
    for (const reply of comments) {
      if (reply.replyToId !== comment.id) continue;
      lines.push(
        `  - ${head(reply, "reply")}`,
        ...indent(reply.content, "    "),
      );
    }
  }
  return lines;
}

function contentLines(content: string | undefined) {
  return content?.trim() ? ["content:", content.trim()] : [];
}

export async function renderItems(db: SpaceDatabase, ids: string[]) {
  const { tasks, templates, notes } = await selectAsync(db, {
    selector: itemsByIds,
    args: { ids },
  });
  const context = await loadTaskContext(db, tasks, { withLocations: true });
  const checklistItems = await selectAsync(db, {
    selector: checklistItemsOfParents,
    args: {
      taskIds: tasks.map((task) => task.id),
      templateIds: templates.map((template) => template.id),
    },
  });
  const locations = await loadLocations(db, [
    ...new Set([...templates, ...notes].map((item) => item.projectSectionId)),
  ]);
  const commented = [
    ...tasks.map(commentedAs(taskType)),
    ...templates.map(commentedAs(taskTemplateType)),
    ...notes.map(commentedAs(noteType)),
  ];
  const comments = await selectAsync(db, {
    selector: commentsOfItems,
    args: { items: commented },
  });
  const commentsOf = (type: CommentParentType, id: string) =>
    commentLines(
      comments.filter((c) => c.parentType === type && c.parentId === id),
      context.creators,
    );

  const blocks = new Map<string, string>();
  for (const task of tasks) {
    blocks.set(
      task.id,
      [
        `### Task`,
        taskLine(task, context, { details: false }),
        ...contentLines(task.content),
        ...checklistLines(
          checklistItems.filter((item) => item.parentId === task.id),
        ),
        ...commentsOf(taskType, task.id),
      ].join("\n"),
    );
  }
  for (const template of templates) {
    blocks.set(
      template.id,
      [
        `### Recurring template: ${itemTitle(template.title)} (${template.id})`,
        withCreator(
          `repeats ${template.repeatRule}${template.time ? ` at ${template.time}` : ""} · in ${locations.get(template.projectSectionId) ?? "?"}`,
          template,
          context.creators,
        ),
        ...contentLines(template.content),
        ...checklistLines(
          checklistItems.filter((item) => item.parentId === template.id),
        ),
        ...commentsOf(taskTemplateType, template.id),
      ].join("\n"),
    );
  }
  for (const note of notes) {
    blocks.set(
      note.id,
      [
        `### Note: ${itemTitle(note.title)} (${note.id})`,
        withCreator(
          `in ${locations.get(note.projectSectionId) ?? "?"}`,
          note,
          context.creators,
        ),
        ...contentLines(note.content),
        ...commentsOf(noteType, note.id),
      ].join("\n"),
    );
  }

  return ids.map((id) => blocks.get(id) ?? `### Not found: ${id}`).join("\n\n");
}

// The lines of tasks, notes and templates, in the order of ids, as views show
// them, with where each one is.
export async function itemLinesById(db: SpaceDatabase, ids: string[]) {
  const { tasks, templates, notes } = await selectAsync(db, {
    selector: itemsByIds,
    args: { ids },
  });
  const context = await loadTaskContext(db, tasks, {
    withLocations: true,
    commented: [
      ...templates.map(commentedAs(taskTemplateType)),
      ...notes.map(commentedAs(noteType)),
    ],
  });
  const locations = await loadLocations(db, [
    ...new Set([...templates, ...notes].map((item) => item.projectSectionId)),
  ]);
  const lines = new Map<string, string>();
  for (const task of tasks) lines.set(task.id, taskLine(task, context));
  for (const note of notes) {
    lines.set(
      note.id,
      noteLine(note, context, locations.get(note.projectSectionId)),
    );
  }
  for (const template of templates) {
    lines.set(
      template.id,
      templateLine(template, context, locations.get(template.projectSectionId)),
    );
  }
  return lines;
}

export async function renderItemLines(db: SpaceDatabase, ids: string[]) {
  const lines = await itemLinesById(db, ids);
  return ids.flatMap((id) => lines.get(id) ?? []).join("\n");
}

export function encodeTrashCursor(row: { trashedAt: number; id: string }) {
  return `${row.trashedAt}:${row.id}`;
}

function decodeTrashCursor(cursor: string) {
  const at = cursor.indexOf(":");
  const trashedAt = Number(cursor.slice(0, at));
  if (at < 1 || !Number.isSafeInteger(trashedAt)) {
    throw new BadRequestError("cursor is not one list_trash returned");
  }
  return { trashedAt, id: cursor.slice(at + 1) };
}

export async function renderTrash(
  db: SpaceDatabase,
  { limit, cursor }: { limit: number; cursor?: string },
) {
  const rows = await selectAsync(db, {
    selector: trashPage,
    args: {
      limit,
      cursor: cursor === undefined ? null : decodeTrashCursor(cursor),
    },
  });
  const shown = rows.slice(0, limit);
  if (shown.length === 0)
    return cursor ? "No more trashed items." : "The trash is empty.";

  const items = shown.map((row) => ("task" in row ? row.task : row.note));
  const [locations, creators] = await Promise.all([
    loadLocations(db, [...new Set(items.map((item) => item.projectSectionId))]),
    loadCreators(db),
  ]);
  const lines = ["Trash, latest first (restore_trash takes these IDs):"];
  for (const row of shown) {
    const item = "task" in row ? row.task : row.note;
    const head =
      "task" in row
        ? `- [${row.task.state === "done" ? "x" : " "}] ${itemTitle(row.task.title)} (${row.id})`
        : `- note: ${itemTitle(row.note.title)} (${row.id})`;
    const location = locations.get(item.projectSectionId);
    lines.push(
      [
        head,
        `trashed ${utcMinute(row.trashedAt)}`,
        location ? `was in ${location}` : "restores to the inbox",
        ...creatorParts(item, creators),
      ].join(" · "),
    );
  }
  if (rows.length > limit) {
    lines.push(
      `- …more (list_trash with cursor ${encodeTrashCursor(shown.at(-1)!)})`,
    );
  }
  return lines.join("\n");
}
