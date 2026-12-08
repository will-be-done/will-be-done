import {
  deleteRows,
  selectFrom,
  type SubscribableDB,
  upsert,
  v,
  type SelectorGenerator,
  type ActionGenerator,
} from "@will-be-done/hyperdb";
import { action, selector } from "../builders";
import {
  type ProjectSection,
  type ProjectSectionTaskStats,
  type Project,
  type ScheduledTodoTask,
  type Task,
  type DailyEntry,
  type DailyList,
  type DailyTaskCounts,
  dailyListsTable,
  dailyTaskCountsTable,
  projectSectionsTable,
  projectSectionTaskStatsTable,
  projectsTable,
  scheduledTodoTasksTable,
  spaceMigrationsTable,
  dailyEntriesTable,
  tasksTable,
} from "./tables";
import { projectSectionsByProjectId } from "./projectSections";
import { tasksByIds } from "./tasks";
import { dailyDateFormat } from "./utils";
import { parse } from "date-fns";

const projectSectionTaskStatsMigrationId = "project-section-task-stats-v1";
const scheduledTodoTasksMigrationId = "scheduled-todo-tasks-project-section-v1";
const dailyTaskCountsMigrationId = "daily-task-counts-v1";

const emptyProjectSectionTaskStats = (id: string): ProjectSectionTaskStats => ({
  id,
  total: 0,
  todo: 0,
  done: 0,
});

function applyTaskDelta(
  stats: ProjectSectionTaskStats,
  task: Task,
  delta: 1 | -1,
): ProjectSectionTaskStats {
  return {
    ...stats,
    total: stats.total + delta,
    [task.state]: stats[task.state] + delta,
  };
}

function normalizeProjectSectionTaskStats(
  stats: ProjectSectionTaskStats,
): ProjectSectionTaskStats {
  return {
    ...stats,
    total: Math.max(0, stats.total),
    todo: Math.max(0, stats.todo),
    done: Math.max(0, stats.done),
  };
}

function getScheduledAt(dailyList: DailyList): number {
  return parse(dailyList.date, dailyDateFormat, new Date()).getTime();
}

function* refreshScheduledTodoTasks(
  taskIds: Iterable<string>,
): ActionGenerator<void> {
  const uniqueTaskIds = [...new Set(taskIds)];
  if (uniqueTaskIds.length === 0) return;

  const tasks = yield* selectFrom(tasksTable, "byId").where((q) =>
    uniqueTaskIds.map((id) => q.eq("id", id)),
  );
  const taskById = new Map((tasks as Task[]).map((task) => [task.id, task]));

  const entries = yield* selectFrom(dailyEntriesTable, "byTaskId").where((q) =>
    uniqueTaskIds.map((id) => q.eq("taskId", id)),
  );
  const dailyEntryMapByTaskId = new Map(
    (entries as DailyEntry[]).map((entry) => [entry.taskId, entry]),
  );
  const dailyListIds = [
    ...new Set((entries as DailyEntry[]).map((entry) => entry.dailyListId)),
  ];
  const dailyLists =
    dailyListIds.length > 0
      ? yield* selectFrom(dailyListsTable, "byId").where((q) =>
          dailyListIds.map((id) => q.eq("id", id)),
        )
      : [];
  const dailyListById = new Map(
    (dailyLists as DailyList[]).map((dailyList) => [dailyList.id, dailyList]),
  );

  const nextRows: ScheduledTodoTask[] = [];
  const staleIds: string[] = [];

  for (const taskId of uniqueTaskIds) {
    const task = taskById.get(taskId);
    const entry = dailyEntryMapByTaskId.get(taskId);
    const dailyList = entry ? dailyListById.get(entry.dailyListId) : undefined;

    if (task?.state === "todo" && dailyList) {
      nextRows.push({
        id: task.id,
        scheduledAt: getScheduledAt(dailyList),
        projectSectionId: task.projectSectionId,
      });
    } else {
      staleIds.push(taskId);
    }
  }

  if (nextRows.length > 0) {
    yield* upsert(scheduledTodoTasksTable, nextRows);
  }
  if (staleIds.length > 0) {
    yield* deleteRows(scheduledTodoTasksTable, staleIds);
  }
}

function* refreshScheduledTodoTasksForDailyLists(
  dailyListIds: Iterable<string>,
): ActionGenerator<void> {
  const uniqueDailyListIds = [...new Set(dailyListIds)];
  if (uniqueDailyListIds.length === 0) return;

  const entries = yield* selectFrom(
    dailyEntriesTable,
    "byDailyListIdTokenOrdered",
  ).where((q) =>
    uniqueDailyListIds.map((dailyListId) => q.eq("dailyListId", dailyListId)),
  );

  yield* refreshScheduledTodoTasks(
    (entries as DailyEntry[]).map((entry) => entry.taskId),
  );
}

function countTasksByDate(
  dates: Iterable<string>,
  dailyLists: DailyList[],
  entries: DailyEntry[],
  tasks: Task[],
): Map<string, DailyTaskCounts> {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const dateByListId = new Map(dailyLists.map((list) => [list.id, list.date]));
  const counts = new Map<string, DailyTaskCounts>();
  for (const id of dates) counts.set(id, { id, todo: 0, done: 0 });
  for (const entry of entries) {
    const task = taskById.get(entry.taskId);
    const date = dateByListId.get(entry.dailyListId);
    if (task && date) counts.get(date)![task.state] += 1;
  }
  return counts;
}

// Recounts the given "yyyy-MM-dd" dates from their entries and tasks, so
// applying a change twice leaves the counts exact.
function* refreshDailyTaskCounts(
  dates: Iterable<string>,
): ActionGenerator<void> {
  const uniqueDates = [...new Set(dates)];
  if (uniqueDates.length === 0) return;

  const dailyLists = (yield* selectFrom(dailyListsTable, "byDate").where((q) =>
    uniqueDates.map((date) => q.eq("date", date)),
  )) as DailyList[];
  const entries: DailyEntry[] =
    dailyLists.length > 0
      ? yield* selectFrom(dailyEntriesTable, "byDailyListIdTokenOrdered").where(
          (q) => dailyLists.map((list) => q.eq("dailyListId", list.id)),
        )
      : [];
  const tasks: Task[] =
    entries.length > 0
      ? yield* selectFrom(tasksTable, "byId").where((q) =>
          entries.map((entry) => q.eq("id", entry.taskId)),
        )
      : [];
  const counts = countTasksByDate(uniqueDates, dailyLists, entries, tasks);

  const existing = (yield* selectFrom(dailyTaskCountsTable, "byId").where((q) =>
    uniqueDates.map((id) => q.eq("id", id)),
  )) as DailyTaskCounts[];
  const existingById = new Map(existing.map((row) => [row.id, row]));

  const changed: DailyTaskCounts[] = [];
  const emptied: string[] = [];
  for (const row of counts.values()) {
    const old = existingById.get(row.id);
    if (row.todo + row.done === 0) {
      if (old) emptied.push(row.id);
    } else if (old?.todo !== row.todo || old.done !== row.done) {
      changed.push(row);
    }
  }
  if (changed.length > 0) yield* upsert(dailyTaskCountsTable, changed);
  if (emptied.length > 0) yield* deleteRows(dailyTaskCountsTable, emptied);
}

// A change op's row before and after it.
function rowsOfOp<T>(op: object): [T | undefined, T | undefined] {
  return [
    ("oldValue" in op ? op.oldValue : undefined) as T | undefined,
    ("newValue" in op ? op.newValue : undefined) as T | undefined,
  ];
}

function* datesOfDailyLists(
  dailyListIds: Iterable<string>,
): ActionGenerator<string[]> {
  const ids = [...new Set(dailyListIds)];
  if (ids.length === 0) return [];
  const lists = (yield* selectFrom(dailyListsTable, "byId").where((q) =>
    ids.map((id) => q.eq("id", id)),
  )) as DailyList[];
  return lists.map((list) => list.date);
}

export const rebuildDailyTaskCounts = action({
  name: "rebuildDailyTaskCounts",
  args: {},
  handler: function* rebuildDailyTaskCounts(): ActionGenerator<void> {
    const existing = yield* selectFrom(dailyTaskCountsTable, "byIds");
    if (existing.length > 0) {
      yield* deleteRows(
        dailyTaskCountsTable,
        existing.map((row) => row.id),
      );
    }

    // Whole-table scans: one OR per row would exceed SQLite's bound
    // parameter limit in large spaces.
    const dailyLists = (yield* selectFrom(
      dailyListsTable,
      "byIds",
    )) as DailyList[];
    const entries = (yield* selectFrom(
      dailyEntriesTable,
      "byIds",
    )) as DailyEntry[];
    const tasks = (yield* selectFrom(tasksTable, "byIds")) as Task[];
    const rows = [
      ...countTasksByDate(
        dailyLists.map((list) => list.date),
        dailyLists,
        entries,
        tasks,
      ).values(),
    ].filter((row) => row.todo + row.done > 0);
    if (rows.length > 0) yield* upsert(dailyTaskCountsTable, rows);
  },
});

export const migrateDailyTaskCounts = action({
  name: "migrateDailyTaskCounts",
  args: {},
  handler: function* migrateDailyTaskCounts(): ActionGenerator<void> {
    const existingMigration = yield* selectFrom(spaceMigrationsTable, "byId")
      .where((q) => q.eq("id", dailyTaskCountsMigrationId))
      .firstOr(null);
    if (existingMigration) return;

    yield* rebuildDailyTaskCounts({});
    yield* upsert(spaceMigrationsTable, [
      { id: dailyTaskCountsMigrationId, appliedAt: Date.now() },
    ]);
  },
});

// Counts for the "yyyy-MM-dd" dates from `from` through `to`.
export const dailyTaskCountsInRange = selector({
  name: "dailyTaskCountsInRange",
  args: { from: v.string(), to: v.string() },
  handler: function* dailyTaskCountsInRange({ from, to }) {
    return (yield* selectFrom(dailyTaskCountsTable, "byIds").where((q) =>
      q.gte("id", from).lte("id", to),
    )) as DailyTaskCounts[];
  },
});

export const rebuildProjectSectionTaskStats = action({
  name: "rebuildProjectSectionTaskStats",
  args: {},
  handler: function* rebuildProjectSectionTaskStats(): ActionGenerator<void> {
    const existingStats = yield* selectFrom(
      projectSectionTaskStatsTable,
      "byIds",
    );
    if (existingStats.length > 0) {
      yield* deleteRows(
        projectSectionTaskStatsTable,
        existingStats.map((stats) => stats.id),
      );
    }

    const tasks = yield* selectFrom(
      tasksTable,
      "byProjectSectionIdOrderStates",
    );
    const statsBySectionId = new Map<string, ProjectSectionTaskStats>();

    for (const task of tasks) {
      const existingStats =
        statsBySectionId.get(task.projectSectionId) ??
        emptyProjectSectionTaskStats(task.projectSectionId);

      statsBySectionId.set(
        task.projectSectionId,
        applyTaskDelta(existingStats, task, 1),
      );
    }

    const nextStats = [...statsBySectionId.values()].filter(
      (stats) => stats.total > 0,
    );
    if (nextStats.length > 0) {
      yield* upsert(projectSectionTaskStatsTable, nextStats);
    }
  },
});

export const migrateProjectSectionTaskStats = action({
  name: "migrateProjectSectionTaskStats",
  args: {},
  handler: function* migrateProjectSectionTaskStats(): ActionGenerator<void> {
    const existingMigration = yield* selectFrom(spaceMigrationsTable, "byId")
      .where((q) => q.eq("id", projectSectionTaskStatsMigrationId))
      .firstOr(null);
    if (existingMigration) return;

    yield* rebuildProjectSectionTaskStats({});
    yield* upsert(spaceMigrationsTable, [
      {
        id: projectSectionTaskStatsMigrationId,
        appliedAt: Date.now(),
      },
    ]);
  },
});

export const rebuildScheduledTodoTasks = action({
  name: "rebuildScheduledTodoTasks",
  args: {},
  handler: function* rebuildScheduledTodoTasks(): ActionGenerator<void> {
    const existingRows = yield* selectFrom(scheduledTodoTasksTable, "byIds");
    if (existingRows.length > 0) {
      yield* deleteRows(
        scheduledTodoTasksTable,
        existingRows.map((row) => row.id),
      );
    }

    const entries = yield* selectFrom(dailyEntriesTable, "byIds");
    yield* refreshScheduledTodoTasks(
      (entries as DailyEntry[]).map((entry) => entry.taskId),
    );
  },
});

export const migrateScheduledTodoTasks = action({
  name: "migrateScheduledTodoTasks",
  args: {},
  handler: function* migrateScheduledTodoTasks(): ActionGenerator<void> {
    const existingMigration = yield* selectFrom(spaceMigrationsTable, "byId")
      .where((q) => q.eq("id", scheduledTodoTasksMigrationId))
      .firstOr(null);
    if (existingMigration) return;

    yield* rebuildScheduledTodoTasks({});
    yield* upsert(spaceMigrationsTable, [
      {
        id: scheduledTodoTasksMigrationId,
        appliedAt: Date.now(),
      },
    ]);
  },
});

export const projectTasksCount = selector({
  name: "projectTasksCount",
  args: { projectId: v.string() },
  handler: function* projectTasksCount({ projectId }) {
    const sections = yield* projectSectionsByProjectId({ projectId });
    const projectSectionIds = sections.map((section) => section.id);
    if (projectSectionIds.length === 0) return 0;

    const stats = yield* selectFrom(projectSectionTaskStatsTable, "byId").where(
      (q) => projectSectionIds.map((id) => q.eq("id", id)),
    );

    return stats.reduce((count, stat) => count + stat.todo, 0);
  },
});

export const allScheduledTodoTasks = selector({
  name: "allScheduledTodoTasks",
  args: {},
  handler: function* allScheduledTodoTasks() {
    return (yield* selectFrom(
      scheduledTodoTasksTable,
      "byScheduledAtId",
    )) as ScheduledTodoTask[];
  },
});

export type ScheduledTodoTaskPageItem = {
  task: Task;
  scheduledAt: number;
};

export type ScheduledTodoTaskPage = {
  items: ScheduledTodoTaskPageItem[];
  nextCursor: { scheduledAt: number; id: string } | null;
};

export const listScheduledTasks = selector({
  name: "listScheduledTasks",
  args: {
    fromInclusive: v.number(),
    toExclusive: v.number(),
    cursorScheduledAt: v.union(v.number(), v.null()),
    cursorId: v.union(v.string(), v.null()),
    limit: v.number(),
  },
  handler: function* listScheduledTasks({
    fromInclusive,
    toExclusive,
    cursorScheduledAt,
    cursorId,
    limit,
  }): SelectorGenerator<ScheduledTodoTaskPage> {
    if (
      cursorScheduledAt !== null &&
      (cursorScheduledAt < fromInclusive || cursorScheduledAt >= toExclusive)
    ) {
      return { items: [], nextCursor: null };
    }

    const rawLimit = limit + 1;
    let rows: ScheduledTodoTask[];
    if (cursorScheduledAt === null || cursorId === null) {
      rows = yield* selectFrom(scheduledTodoTasksTable, "byScheduledAtId")
        .where((q) =>
          q.gte("scheduledAt", fromInclusive).lt("scheduledAt", toExclusive),
        )
        .order("asc")
        .limit(rawLimit);
    } else {
      const remainingAtCursor = yield* selectFrom(
        scheduledTodoTasksTable,
        "byScheduledAtId",
      )
        .where((q) =>
          q.eq("scheduledAt", cursorScheduledAt).gte("id", cursorId),
        )
        .order("asc")
        .limit(rawLimit + 1);
      const nextRows =
        remainingAtCursor[0]?.id === cursorId
          ? remainingAtCursor.slice(1)
          : remainingAtCursor.slice(0, rawLimit);

      if (nextRows.length < rawLimit) {
        nextRows.push(
          ...(yield* selectFrom(scheduledTodoTasksTable, "byScheduledAtId")
            .where((q) =>
              q
                .gt("scheduledAt", cursorScheduledAt)
                .lt("scheduledAt", toExclusive),
            )
            .order("asc")
            .limit(rawLimit - nextRows.length)),
        );
      }
      rows = nextRows;
    }

    const tasks = yield* tasksByIds({ ids: rows.map((row) => row.id) });
    const taskById = new Map(tasks.map((task) => [task.id, task]));
    const items = rows.flatMap((row) => {
      const task = taskById.get(row.id);
      return task ? [{ task, scheduledAt: row.scheduledAt }] : [];
    });

    const lastPageItem = items[limit - 1];
    const lastRawRow = rows.at(-1);
    const nextCursor =
      items.length > limit && lastPageItem
        ? { scheduledAt: lastPageItem.scheduledAt, id: lastPageItem.task.id }
        : rows.length > limit && lastRawRow
          ? { scheduledAt: lastRawRow.scheduledAt, id: lastRawRow.id }
          : null;

    return { items: items.slice(0, limit), nextCursor };
  },
});

export type ProjectWithTaskStats = {
  project: Project;
  notDoneCount: number;
  overdueCount: number;
};

export const projectsWithTaskStats = selector({
  name: "projectsWithTaskStats",
  args: { currentDate: v.number() },
  handler: function* ({
    currentDate,
  }): SelectorGenerator<ProjectWithTaskStats[]> {
    const projects = yield* selectFrom(projectsTable, "byOrderToken");
    if (projects.length === 0) return [];

    const sections = yield* selectFrom(
      projectSectionsTable,
      "byProjectIdOrderToken",
    ).where((q) => projects.map((project) => q.eq("projectId", project.id)));
    const projectSectionIds = sections.map((section) => section.id);

    const stats =
      projectSectionIds.length > 0
        ? yield* selectFrom(projectSectionTaskStatsTable, "byId").where((q) =>
            projectSectionIds.map((id) => q.eq("id", id)),
          )
        : [];
    const statsBySectionId = new Map(stats.map((stat) => [stat.id, stat]));

    const notDoneCountByProjectId = new Map<string, number>();
    for (const section of sections) {
      const count = statsBySectionId.get(section.id)?.todo ?? 0;
      notDoneCountByProjectId.set(
        section.projectId,
        (notDoneCountByProjectId.get(section.projectId) ?? 0) + count,
      );
    }

    const sectionById = new Map(
      sections.map((section) => [section.id, section]),
    );
    const overdueScheduledTasks = yield* selectFrom(
      scheduledTodoTasksTable,
      "byScheduledAtId",
    ).where((q) => q.lt("scheduledAt", currentDate));
    const overdueCountByProjectId = new Map<string, number>();
    for (const scheduledTask of overdueScheduledTasks) {
      const section = sectionById.get(scheduledTask.projectSectionId);
      if (!section) continue;

      overdueCountByProjectId.set(
        section.projectId,
        (overdueCountByProjectId.get(section.projectId) ?? 0) + 1,
      );
    }

    return projects.map((project) => ({
      project,
      notDoneCount: notDoneCountByProjectId.get(project.id) ?? 0,
      overdueCount: overdueCountByProjectId.get(project.id) ?? 0,
    }));
  },
});

export function installProjectTaskStatsHooks(db: SubscribableDB) {
  db.afterChange(
    function* updateProjectSectionTaskStats(_db, table, _traits, ops) {
      if (ops.length === 0) return;
      if (table !== tasksTable && table !== projectSectionsTable) return;

      if (table === projectSectionsTable) {
        const deletedSectionIds = ops
          .filter((op) => op.type === "delete")
          .map((op) => (op.oldValue as ProjectSection).id);

        if (deletedSectionIds.length > 0) {
          yield* deleteRows(projectSectionTaskStatsTable, deletedSectionIds);
        }
        return;
      }

      const changedSectionIds = new Set<string>();
      for (const op of ops) {
        if (op.type === "insert") {
          changedSectionIds.add((op.newValue as Task).projectSectionId);
        } else if (op.type === "upsert") {
          if (op.oldValue) {
            changedSectionIds.add((op.oldValue as Task).projectSectionId);
          }
          changedSectionIds.add((op.newValue as Task).projectSectionId);
        } else {
          changedSectionIds.add((op.oldValue as Task).projectSectionId);
        }
      }

      if (changedSectionIds.size === 0) return;

      const existingStats = yield* selectFrom(
        projectSectionTaskStatsTable,
        "byId",
      ).where((q) => [...changedSectionIds].map((id) => q.eq("id", id)));
      const statsBySectionId = new Map(
        existingStats.map((stats) => [stats.id, stats]),
      );

      for (const projectSectionId of changedSectionIds) {
        if (!statsBySectionId.has(projectSectionId)) {
          statsBySectionId.set(
            projectSectionId,
            emptyProjectSectionTaskStats(projectSectionId),
          );
        }
      }

      for (const op of ops) {
        if (op.type === "insert") {
          const task = op.newValue as Task;
          const stats = statsBySectionId.get(task.projectSectionId)!;
          statsBySectionId.set(
            task.projectSectionId,
            applyTaskDelta(stats, task, 1),
          );
        } else if (op.type === "upsert") {
          if (op.oldValue) {
            const oldTask = op.oldValue as Task;
            const stats = statsBySectionId.get(oldTask.projectSectionId)!;
            statsBySectionId.set(
              oldTask.projectSectionId,
              applyTaskDelta(stats, oldTask, -1),
            );
          }

          const newTask = op.newValue as Task;
          const stats = statsBySectionId.get(newTask.projectSectionId)!;
          statsBySectionId.set(
            newTask.projectSectionId,
            applyTaskDelta(stats, newTask, 1),
          );
        } else {
          const task = op.oldValue as Task;
          const stats = statsBySectionId.get(task.projectSectionId)!;
          statsBySectionId.set(
            task.projectSectionId,
            applyTaskDelta(stats, task, -1),
          );
        }
      }

      const nextStats: ProjectSectionTaskStats[] = [];
      const emptyStatsIds: string[] = [];

      for (const stats of statsBySectionId.values()) {
        const normalizedStats = normalizeProjectSectionTaskStats(stats);
        if (normalizedStats.total <= 0) {
          emptyStatsIds.push(normalizedStats.id);
        } else {
          nextStats.push(normalizedStats);
        }
      }

      if (nextStats.length > 0) {
        yield* upsert(projectSectionTaskStatsTable, nextStats);
      }
      if (emptyStatsIds.length > 0) {
        yield* deleteRows(projectSectionTaskStatsTable, emptyStatsIds);
      }
    },
  );

  db.afterChange(function* updateScheduledTodoTasks(_db, table, _traits, ops) {
    if (ops.length === 0) return;
    if (
      table !== tasksTable &&
      table !== dailyEntriesTable &&
      table !== dailyListsTable &&
      table !== projectSectionsTable
    ) {
      return;
    }

    if (table === projectSectionsTable) {
      const deletedSectionIds = ops
        .filter((op) => op.type === "delete")
        .map((op) => (op.oldValue as ProjectSection).id);
      if (deletedSectionIds.length === 0) return;

      const staleRows = yield* selectFrom(
        scheduledTodoTasksTable,
        "byProjectSectionId",
      ).where((q) =>
        deletedSectionIds.map((projectSectionId) =>
          q.eq("projectSectionId", projectSectionId),
        ),
      );
      if (staleRows.length > 0) {
        yield* deleteRows(
          scheduledTodoTasksTable,
          staleRows.map((row) => row.id),
        );
      }
      return;
    }

    if (table === dailyListsTable) {
      const changedDailyListIds = new Set<string>();
      for (const op of ops) {
        if (op.type === "insert") {
          changedDailyListIds.add((op.newValue as DailyList).id);
        } else if (op.type === "upsert") {
          if (op.oldValue) {
            changedDailyListIds.add((op.oldValue as DailyList).id);
          }
          changedDailyListIds.add((op.newValue as DailyList).id);
        } else {
          changedDailyListIds.add((op.oldValue as DailyList).id);
        }
      }

      yield* refreshScheduledTodoTasksForDailyLists(changedDailyListIds);
      return;
    }

    const changedTaskIds = new Set<string>();
    for (const op of ops) {
      if (op.type === "insert") {
        const value = op.newValue as Task | DailyEntry;
        changedTaskIds.add(
          value.type === "dailyEntry" ? value.taskId : value.id,
        );
      } else if (op.type === "upsert") {
        if (op.oldValue) {
          const oldValue = op.oldValue as Task | DailyEntry;
          changedTaskIds.add(
            oldValue.type === "dailyEntry" ? oldValue.taskId : oldValue.id,
          );
        }
        const newValue = op.newValue as Task | DailyEntry;
        changedTaskIds.add(
          newValue.type === "dailyEntry" ? newValue.taskId : newValue.id,
        );
      } else {
        const value = op.oldValue as Task | DailyEntry;
        changedTaskIds.add(
          value.type === "dailyEntry" ? value.taskId : value.id,
        );
      }
    }

    yield* refreshScheduledTodoTasks(changedTaskIds);
  });

  db.afterChange(function* updateDailyTaskCounts(_db, table, _traits, ops) {
    if (ops.length === 0) return;

    if (table === dailyListsTable) {
      yield* refreshDailyTaskCounts(
        ops.flatMap((op) =>
          rowsOfOp<DailyList>(op)
            .filter((list) => list !== undefined)
            .map((list) => list.date),
        ),
      );
      return;
    }

    if (table === dailyEntriesTable) {
      const dailyListIds = new Set<string>();
      for (const op of ops) {
        const [before, after] = rowsOfOp<DailyEntry>(op);
        // Reordering within a day changes no count.
        if (before?.dailyListId === after?.dailyListId) continue;
        if (before) dailyListIds.add(before.dailyListId);
        if (after) dailyListIds.add(after.dailyListId);
      }
      yield* refreshDailyTaskCounts(yield* datesOfDailyLists(dailyListIds));
      return;
    }

    if (table === tasksTable) {
      const taskIds = new Set<string>();
      for (const op of ops) {
        const [before, after] = rowsOfOp<Task>(op);
        // Title, content, and order edits change no count.
        if (before && after && before.state === after.state) continue;
        const task = after ?? before;
        if (task) taskIds.add(task.id);
      }
      if (taskIds.size === 0) return;
      const entries = (yield* selectFrom(dailyEntriesTable, "byTaskId").where(
        (q) => [...taskIds].map((taskId) => q.eq("taskId", taskId)),
      )) as DailyEntry[];
      yield* refreshDailyTaskCounts(
        yield* datesOfDailyLists(entries.map((entry) => entry.dailyListId)),
      );
    }
  });
}
