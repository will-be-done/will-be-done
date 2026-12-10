import { afterEach, describe, expect, it } from "vitest";
import {
  DB,
  SubscribableDB,
  createAction,
  createSelector,
  deleteRows,
  selectFrom,
  upsert,
  execSync,
  selectSync,
  syncDispatch,
  type SelectorGenerator,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { dbIdTrait } from "../traits";
import { appCanDrop, appHandleDrop } from "./app";
import {
  addToDailyList,
  deleteDailyEntriesByTaskIds,
  removeFromDailyList,
  scheduleTask,
} from "./dailyEntries";
import { addToStash, stashEntryByTaskId } from "./stashEntries";
import { createDailyList } from "./dailyLists";
import {
  createProject as createProjectAction,
  notDoneTasksCountExceptDailiesAndStashCount,
  notDoneTasksCountExceptDailiesCount,
  overdueTasksCountExceptDailiesAndStashCount,
  overdueTasksCountExceptDailiesCount,
} from "./projects";
import {
  dailyTaskCountsInRange,
  installProjectTaskStatsHooks,
  migrateDailyTaskCounts,
  migrateProjectSectionTaskStats,
  migrateScheduledTodoTasks,
  projectTasksCount,
  projectsWithTaskStats,
  rebuildProjectSectionTaskStats,
  rebuildScheduledTodoTasks,
} from "./taskStats";
import {
  createProjectSection,
  createTaskInSection,
  projectSectionsByProjectId,
} from "./projectSections";
import { projectSectionItemIds } from "./projectSectionItems";
import { taskById, updateTask } from "./tasks";
import {
  DailyEntry,
  DailyList,
  dailyListsTable,
  dailyTaskCountsTable,
  Project,
  projectSectionsTable,
  projectSectionTaskStatsTable,
  ProjectSection,
  projectsTable,
  projectFoldersTable,
  scheduledTodoTasksTable,
  spaceMigrationsTable,
  stashEntryType,
  stashEntriesTable,
  Task,
  dailyEntriesTable,
  tasksTable,
  taskTemplatesTable,
  notesTable,
} from "./tables";

const selector = createSelector();

function runSelector<T>(
  db: DB | SubscribableDB,
  handler: () => SelectorGenerator<T>,
  _deps: unknown[],
): T {
  const testSelector = selector({
    name: "testSelector",
    args: {},
    handler,
  });
  return selectSync(db, { selector: testSelector, args: {} });
}

function createDB() {
  const driver = new BptreeInmemDriver();
  const spaceId = "a0000000-0000-4000-8000-000000000001";
  const db = new DB(driver, { traits: [dbIdTrait("space", spaceId)] });

  execSync(
    db.loadTables([
      dailyListsTable,
      dailyTaskCountsTable,
      projectSectionsTable,
      projectSectionTaskStatsTable,
      projectsTable,
      projectFoldersTable,
      scheduledTodoTasksTable,
      spaceMigrationsTable,
      stashEntriesTable,
      dailyEntriesTable,
      taskTemplatesTable,
      notesTable,
      tasksTable,
    ]),
  );

  return db;
}

function createDBWithTaskStatsHooks() {
  const db = new SubscribableDB(createDB());
  installProjectTaskStatsHooks(db);

  return db;
}

function createProject(
  db: DB | SubscribableDB,
  attrs: { id?: string; title?: string } = {},
) {
  const project = syncDispatch(
    db,
    createProjectAction({
      project: {
        id: attrs.id ?? "project-1",
        title: attrs.title ?? "Project",
      },
      position: "append",
    }),
  ) as Project;

  const section = runSelector<ProjectSection>(
    db,
    function* () {
      return (yield* projectSectionsByProjectId({
        projectId: project.id,
      }))[0];
    },
    [],
  );

  return { project, section };
}

function createTask(
  db: DB | SubscribableDB,
  projectSectionId: string,
  id: string,
) {
  return syncDispatch(
    db,
    createTaskInSection({
      projectSectionId,
      position: "append",
      taskAttrs: { id },
    }),
  ) as Task;
}

describe("project task stats cache", () => {
  it("updates cached project counts from task changes", () => {
    const db = createDBWithTaskStatsHooks();
    const { project, section } = createProject(db);

    const task = createTask(db, section.id, "cached-task");

    const insertedCount = runSelector<number>(
      db,
      function* () {
        return yield* projectTasksCount({ projectId: project.id });
      },
      [],
    );
    expect(insertedCount).toBe(1);

    syncDispatch(db, updateTask({ id: task.id, task: { state: "done" } }));

    const completedCount = runSelector<number>(
      db,
      function* () {
        return yield* projectTasksCount({ projectId: project.id });
      },
      [],
    );
    expect(completedCount).toBe(0);
  });

  it("rebuilds cached project counts from existing tasks", () => {
    const db = createDB();
    const { project, section } = createProject(db);

    createTask(db, section.id, "existing-task");
    const completedTask = createTask(db, section.id, "completed-existing-task");
    syncDispatch(
      db,
      updateTask({ id: completedTask.id, task: { state: "done" } }),
    );

    syncDispatch(db, rebuildProjectSectionTaskStats({}));

    const count = runSelector<number>(
      db,
      function* () {
        return yield* projectTasksCount({ projectId: project.id });
      },
      [],
    );
    expect(count).toBe(1);
  });

  it("migrates cached project counts once from existing tasks", () => {
    const db = createDB();
    const { project, section } = createProject(db);

    createTask(db, section.id, "migration-existing-task");
    const completedTask = createTask(
      db,
      section.id,
      "migration-completed-existing-task",
    );
    syncDispatch(
      db,
      updateTask({ id: completedTask.id, task: { state: "done" } }),
    );

    syncDispatch(db, migrateProjectSectionTaskStats({}));

    const migratedCount = runSelector<number>(
      db,
      function* () {
        return yield* projectTasksCount({ projectId: project.id });
      },
      [],
    );
    expect(migratedCount).toBe(1);

    createTask(db, section.id, "post-migration-task-without-hook");
    syncDispatch(db, migrateProjectSectionTaskStats({}));

    const countAfterSecondMigration = runSelector<number>(
      db,
      function* () {
        return yield* projectTasksCount({ projectId: project.id });
      },
      [],
    );
    expect(countAfterSecondMigration).toBe(1);
  });

  it("returns all projects with cached task counts in one selector", () => {
    const db = createDBWithTaskStatsHooks();
    const { project, section } = createProject(db);

    createTask(db, section.id, "batched-visible-task");
    const completedTask = createTask(db, section.id, "batched-completed-task");
    syncDispatch(
      db,
      updateTask({ id: completedTask.id, task: { state: "done" } }),
    );

    const projects = runSelector(
      db,
      function* () {
        return yield* projectsWithTaskStats({
          currentDate: new Date(2026, 3, 19).getTime(),
        });
      },
      [],
    );
    const projectWithStats = projects.find(
      (entry) => entry.project.id === project.id,
    );

    expect(projectWithStats?.notDoneCount).toBe(1);
  });

  it("returns overdue project counts in the bulk stats selector", () => {
    const db = createDBWithTaskStatsHooks();
    const { project, section } = createProject(db);

    const overdueTask = createTask(db, section.id, "bulk-overdue-task");
    const todayTask = createTask(db, section.id, "bulk-today-task");
    const completedOverdueTask = createTask(
      db,
      section.id,
      "bulk-completed-overdue-task",
    );
    syncDispatch(
      db,
      updateTask({ id: completedOverdueTask.id, task: { state: "done" } }),
    );

    const overdueList = syncDispatch(
      db,
      createDailyList({ dailyList: { date: "2026-04-18" } }),
    ) as DailyList;
    const todayList = syncDispatch(
      db,
      createDailyList({ dailyList: { date: "2026-04-19" } }),
    ) as DailyList;

    for (const [taskId, dailyListId] of [
      [overdueTask.id, overdueList.id],
      [completedOverdueTask.id, overdueList.id],
      [todayTask.id, todayList.id],
    ]) {
      syncDispatch(
        db,
        addToDailyList({
          taskId,
          dailyListId,
          position: "append",
        }),
      );
    }

    const projects = runSelector(
      db,
      function* () {
        return yield* projectsWithTaskStats({
          currentDate: new Date(2026, 3, 19).getTime(),
        });
      },
      [],
    );
    const projectWithStats = projects.find(
      (entry) => entry.project.id === project.id,
    );

    expect(projectWithStats?.notDoneCount).toBe(2);
    expect(projectWithStats?.overdueCount).toBe(1);

    syncDispatch(
      db,
      updateTask({ id: overdueTask.id, task: { state: "done" } }),
    );

    const projectsAfterDone = runSelector(
      db,
      function* () {
        return yield* projectsWithTaskStats({
          currentDate: new Date(2026, 3, 19).getTime(),
        });
      },
      [],
    );
    const projectWithStatsAfterDone = projectsAfterDone.find(
      (entry) => entry.project.id === project.id,
    );

    expect(projectWithStatsAfterDone?.notDoneCount).toBe(1);
    expect(projectWithStatsAfterDone?.overdueCount).toBe(0);
  });

  it("rebuilds scheduled todo cache from existing entries", () => {
    const db = createDB();
    const { project, section } = createProject(db);

    const overdueTask = createTask(db, section.id, "rebuild-overdue-task");
    const doneOverdueTask = createTask(
      db,
      section.id,
      "rebuild-done-overdue-task",
    );
    syncDispatch(
      db,
      updateTask({ id: doneOverdueTask.id, task: { state: "done" } }),
    );

    const overdueList = syncDispatch(
      db,
      createDailyList({ dailyList: { date: "2026-04-18" } }),
    ) as DailyList;

    for (const taskId of [overdueTask.id, doneOverdueTask.id]) {
      syncDispatch(
        db,
        addToDailyList({
          taskId,
          dailyListId: overdueList.id,
          position: "append",
        }),
      );
    }

    syncDispatch(db, rebuildScheduledTodoTasks({}));

    const projects = runSelector(
      db,
      function* () {
        return yield* projectsWithTaskStats({
          currentDate: new Date(2026, 3, 19).getTime(),
        });
      },
      [],
    );
    const projectWithStats = projects.find(
      (entry) => entry.project.id === project.id,
    );

    expect(projectWithStats?.overdueCount).toBe(1);
  });

  it("migrates scheduled todo cache once from existing entries", () => {
    const db = createDB();
    const { project, section } = createProject(db);

    const overdueTask = createTask(db, section.id, "migration-overdue-task");
    const overdueList = syncDispatch(
      db,
      createDailyList({ dailyList: { date: "2026-04-18" } }),
    ) as DailyList;
    syncDispatch(
      db,
      addToDailyList({
        taskId: overdueTask.id,
        dailyListId: overdueList.id,
        position: "append",
      }),
    );

    syncDispatch(db, migrateScheduledTodoTasks({}));

    const migratedProjects = runSelector(
      db,
      function* () {
        return yield* projectsWithTaskStats({
          currentDate: new Date(2026, 3, 19).getTime(),
        });
      },
      [],
    );
    const migratedProjectWithStats = migratedProjects.find(
      (entry) => entry.project.id === project.id,
    );

    expect(migratedProjectWithStats?.overdueCount).toBe(1);

    const laterTask = createTask(db, section.id, "post-migration-overdue-task");
    syncDispatch(
      db,
      addToDailyList({
        taskId: laterTask.id,
        dailyListId: overdueList.id,
        position: "append",
      }),
    );
    syncDispatch(db, migrateScheduledTodoTasks({}));

    const projectsAfterSecondMigration = runSelector(
      db,
      function* () {
        return yield* projectsWithTaskStats({
          currentDate: new Date(2026, 3, 19).getTime(),
        });
      },
      [],
    );
    const projectAfterSecondMigration = projectsAfterSecondMigration.find(
      (entry) => entry.project.id === project.id,
    );

    expect(projectAfterSecondMigration?.overdueCount).toBe(1);
  });
});

describe("daily task counts cache", () => {
  const counts = (db: DB | SubscribableDB) =>
    runSelector(
      db,
      function* () {
        return yield* dailyTaskCountsInRange({
          from: "2026-04-01",
          to: "2026-04-30",
        });
      },
      [],
    );
  const schedule = (db: DB | SubscribableDB, taskId: string, date: string) =>
    syncDispatch(db, scheduleTask({ taskId, date, position: "append" }));
  const action = createAction();

  it("counts scheduled tasks on their day as they change", () => {
    const db = createDBWithTaskStatsHooks();
    const { section } = createProject(db);
    const [a, b, c] = ["count-a", "count-b", "count-c"].map((id) =>
      createTask(db, section.id, id),
    );
    schedule(db, a.id, "2026-04-18");
    schedule(db, b.id, "2026-04-18");
    schedule(db, c.id, "2026-04-19");
    expect(counts(db)).toEqual([
      { id: "2026-04-18", todo: 2, done: 0 },
      { id: "2026-04-19", todo: 1, done: 0 },
    ]);

    syncDispatch(db, updateTask({ id: b.id, task: { state: "done" } }));
    expect(counts(db)).toEqual([
      { id: "2026-04-18", todo: 1, done: 1 },
      { id: "2026-04-19", todo: 1, done: 0 },
    ]);

    // Moved: the emptied day loses its row.
    schedule(db, c.id, "2026-04-18");
    expect(counts(db)).toEqual([{ id: "2026-04-18", todo: 2, done: 1 }]);

    syncDispatch(db, removeFromDailyList({ taskId: a.id }));
    // As deleteTasks does: the task row, then its entries.
    syncDispatch(
      db,
      action({
        name: "deleteTaskRow",
        args: {},
        handler: function* () {
          yield* deleteRows(tasksTable, [b.id]);
          yield* deleteDailyEntriesByTaskIds({ taskIds: [b.id] });
        },
      })({}),
    );
    expect(counts(db)).toEqual([{ id: "2026-04-18", todo: 1, done: 0 }]);

    syncDispatch(db, updateTask({ id: c.id, task: { state: "done" } }));
    syncDispatch(db, updateTask({ id: c.id, task: { state: "todo" } }));
    expect(counts(db)).toEqual([{ id: "2026-04-18", todo: 1, done: 0 }]);
  });

  it("leaves counts alone when a task's title changes", () => {
    const db = createDBWithTaskStatsHooks();
    const { section } = createProject(db);
    const task = createTask(db, section.id, "count-title");
    schedule(db, task.id, "2026-04-18");

    let countWrites = 0;
    db.afterChange(function* (_db, table) {
      if (table === dailyTaskCountsTable) countWrites += 1;
    });
    syncDispatch(db, updateTask({ id: task.id, task: { title: "Renamed" } }));

    expect(countWrites).toBe(0);
    expect(counts(db)).toEqual([{ id: "2026-04-18", todo: 1, done: 0 }]);
  });

  it("stays exact when the same change is applied twice", () => {
    const db = createDBWithTaskStatsHooks();
    const { section } = createProject(db);
    const task = createTask(db, section.id, "count-twice");
    schedule(db, task.id, "2026-04-18");
    const target = syncDispatch(
      db,
      createDailyList({ dailyList: { date: "2026-04-19" } }),
    ) as DailyList;
    const entry = runSelector(
      db,
      function* () {
        return (yield* selectFrom(dailyEntriesTable, "byTaskId")
          .where((q) => q.eq("taskId", task.id))
          .first()) as DailyEntry;
      },
      [],
    );
    const moveEntry = action({
      name: "moveEntryAsSyncWould",
      args: {},
      handler: function* () {
        yield* upsert(dailyEntriesTable, [
          { ...entry, dailyListId: target.id },
        ]);
      },
    });

    syncDispatch(db, moveEntry({}));
    syncDispatch(db, moveEntry({}));

    expect(counts(db)).toEqual([{ id: "2026-04-19", todo: 1, done: 0 }]);
  });

  it("migrates counts once from existing entries", () => {
    const db = createDB();
    const { section } = createProject(db);
    const todo = createTask(db, section.id, "migrate-todo");
    const done = createTask(db, section.id, "migrate-done");
    syncDispatch(db, updateTask({ id: done.id, task: { state: "done" } }));
    schedule(db, todo.id, "2026-04-18");
    schedule(db, done.id, "2026-04-18");

    syncDispatch(db, migrateDailyTaskCounts({}));
    expect(counts(db)).toEqual([{ id: "2026-04-18", todo: 1, done: 1 }]);

    // Without hooks only the migration writes counts, and it runs once.
    schedule(db, createTask(db, section.id, "migrate-later").id, "2026-04-18");
    syncDispatch(db, migrateDailyTaskCounts({}));
    expect(counts(db)).toEqual([{ id: "2026-04-18", todo: 1, done: 1 }]);
  });
});

describe("moving stashed tasks through app drops", () => {
  it("treats a stash entry dropped on a project task as its task and removes it from stash", () => {
    const db = createDB();
    const { section } = createProject(db);
    const targetTask = createTask(db, section.id, "target-task");
    const stashedTask = createTask(db, section.id, "stashed-drop-on-task");

    syncDispatch(
      db,
      addToStash({
        taskId: stashedTask.id,
        position: "append",
      }),
    );
    const stashEntryId = runSelector<string>(
      db,
      function* () {
        return (yield* stashEntryByTaskId({ taskId: stashedTask.id }))!.id;
      },
      [],
    );

    const canDrop = runSelector<boolean>(
      db,
      function* () {
        return yield* appCanDrop({
          id: targetTask.id,
          modelType: targetTask.type,
          dropId: stashEntryId,
          dropModelType: stashEntryType,
        });
      },
      [],
    );
    expect(canDrop).toBe(true);

    syncDispatch(
      db,
      appHandleDrop({
        id: targetTask.id,
        modelType: targetTask.type,
        dropId: stashEntryId,
        dropModelType: stashEntryType,
        edge: "top",
      }),
    );

    const taskIds = runSelector<string[]>(
      db,
      function* () {
        return yield* projectSectionItemIds({
          projectSectionId: section.id,
        });
      },
      [],
    );
    const stashEntry = runSelector(
      db,
      function* () {
        return yield* stashEntryByTaskId({ taskId: stashedTask.id });
      },
      [],
    );

    expect(taskIds).toContain(stashedTask.id);
    expect(taskIds).toContain(targetTask.id);
    expect(taskIds.indexOf(stashedTask.id)).toBeLessThan(
      taskIds.indexOf(targetTask.id),
    );
    expect(stashEntry).toBeUndefined();
  });

  it("treats a stash entry dropped on a project section as its task and removes it from stash", () => {
    const db = createDB();
    const { project, section } = createProject(db);
    const targetSection = syncDispatch(
      db,
      createProjectSection({
        sectionDraft: {
          projectId: project.id,
          title: "Target",
        },
        position: "append",
      }),
    ) as ProjectSection;
    const stashedTask = createTask(db, section.id, "stashed-drop-task");

    syncDispatch(
      db,
      addToStash({
        taskId: stashedTask.id,
        position: "append",
      }),
    );
    const stashEntryId = runSelector<string>(
      db,
      function* () {
        return (yield* stashEntryByTaskId({ taskId: stashedTask.id }))!.id;
      },
      [],
    );

    const canDrop = runSelector<boolean>(
      db,
      function* () {
        return yield* appCanDrop({
          id: targetSection.id,
          modelType: targetSection.type,
          dropId: stashEntryId,
          dropModelType: stashEntryType,
        });
      },
      [],
    );
    expect(canDrop).toBe(true);

    syncDispatch(
      db,
      appHandleDrop({
        id: targetSection.id,
        modelType: targetSection.type,
        dropId: stashEntryId,
        dropModelType: stashEntryType,
        edge: "bottom",
      }),
    );

    const movedTask = runSelector<Task | undefined>(
      db,
      function* () {
        return yield* taskById({ id: stashedTask.id });
      },
      [],
    );
    const stashEntry = runSelector(
      db,
      function* () {
        return yield* stashEntryByTaskId({ taskId: stashedTask.id });
      },
      [],
    );

    expect(movedTask?.projectSectionId).toBe(targetSection.id);
    expect(stashEntry).toBeUndefined();
  });

  it("treats a stash entry dropped on a project as its task and removes it from stash", () => {
    const db = createDB();
    const { section } = createProject(db);
    const { project: targetProject, section: targetSection } = createProject(
      db,
      {
        id: "project-2",
        title: "Target project",
      },
    );
    const targetTask = createTask(
      db,
      targetSection.id,
      "target-project-existing-task",
    );
    const stashedTask = createTask(db, section.id, "stashed-drop-on-project");
    syncDispatch(
      db,
      updateTask({ id: stashedTask.id, task: { orderToken: "0" } }),
    );

    syncDispatch(
      db,
      addToStash({
        taskId: stashedTask.id,
        position: "append",
      }),
    );
    const stashEntryId = runSelector<string>(
      db,
      function* () {
        return (yield* stashEntryByTaskId({ taskId: stashedTask.id }))!.id;
      },
      [],
    );

    const canDrop = runSelector<boolean>(
      db,
      function* () {
        return yield* appCanDrop({
          id: targetProject.id,
          modelType: targetProject.type,
          dropId: stashEntryId,
          dropModelType: stashEntryType,
        });
      },
      [],
    );
    expect(canDrop).toBe(true);

    syncDispatch(
      db,
      appHandleDrop({
        id: targetProject.id,
        modelType: targetProject.type,
        dropId: stashEntryId,
        dropModelType: stashEntryType,
        edge: "bottom",
      }),
    );

    const movedTask = runSelector<Task | undefined>(
      db,
      function* () {
        return yield* taskById({ id: stashedTask.id });
      },
      [],
    );
    const stashEntry = runSelector(
      db,
      function* () {
        return yield* stashEntryByTaskId({ taskId: stashedTask.id });
      },
      [],
    );
    const targetTaskIds = runSelector<string[]>(
      db,
      function* () {
        return yield* projectSectionItemIds({
          projectSectionId: targetSection.id,
        });
      },
      [],
    );

    expect(movedTask?.projectSectionId).toBe(targetSection.id);
    expect(targetTaskIds).toEqual([targetTask.id, stashedTask.id]);
    expect(stashEntry).toBeUndefined();
  });
});

describe("reordering project sections through app drops", () => {
  function sectionIds(db: DB, projectId: string) {
    return runSelector<string[]>(
      db,
      function* () {
        return (yield* projectSectionsByProjectId({ projectId })).map(
          (section) => section.id,
        );
      },
      [],
    );
  }

  function dropSection(
    db: DB,
    target: string,
    dropped: string,
    edge: "top" | "bottom",
  ) {
    syncDispatch(
      db,
      appHandleDrop({
        id: target,
        modelType: "projectSection",
        dropId: dropped,
        dropModelType: "projectSection",
        edge,
      }),
    );
  }

  it("places the dropped section before or after the target", () => {
    const db = createDB();
    const { project } = createProject(db);
    for (const id of ["b", "c"]) {
      syncDispatch(
        db,
        createProjectSection({
          sectionDraft: { id, projectId: project.id, title: id },
          position: "append",
        }),
      );
    }
    const [a, b, c] = sectionIds(db, project.id).slice(-3);
    const rest = sectionIds(db, project.id).slice(0, -3);

    dropSection(db, a, c, "top");
    expect(sectionIds(db, project.id)).toEqual([...rest, c, a, b]);

    dropSection(db, b, c, "bottom");
    expect(sectionIds(db, project.id)).toEqual([...rest, a, b, c]);

    dropSection(db, a, b, "bottom");
    expect(sectionIds(db, project.id)).toEqual([...rest, a, b, c]);
  });

  it("ignores a section dropped onto another project's section", () => {
    const db = createDB();
    const { project: first, section: firstSection } = createProject(db);
    const { project: second, section: secondSection } = createProject(db, {
      id: "project-2",
    });
    const before = [sectionIds(db, first.id), sectionIds(db, second.id)];

    dropSection(db, firstSection.id, secondSection.id, "top");

    expect([sectionIds(db, first.id), sectionIds(db, second.id)]).toEqual(
      before,
    );
  });
});

describe("project stash-aware timeline counts", () => {
  it("excludes stashed tasks from the stash-aware not-done count only", () => {
    const db = createDB();
    const { project, section } = createProject(db);

    createTask(db, section.id, "visible-task");
    const stashedTask = createTask(db, section.id, "stashed-task");
    const dailyTask = createTask(db, section.id, "daily-task");
    const completedTask = createTask(db, section.id, "completed-task");
    syncDispatch(
      db,
      updateTask({ id: completedTask.id, task: { state: "done" } }),
    );

    const dailyList = syncDispatch(
      db,
      createDailyList({ dailyList: { date: "2026-04-19" } }),
    ) as DailyList;
    syncDispatch(
      db,
      addToDailyList({
        taskId: dailyTask.id,
        dailyListId: dailyList.id,
        position: "append",
      }),
    );
    syncDispatch(
      db,
      addToStash({
        taskId: stashedTask.id,
        position: "append",
      }),
    );

    const existingCount = runSelector<number>(
      db,
      function* () {
        return yield* notDoneTasksCountExceptDailiesCount({
          projectId: project.id,
          exceptDailyListIds: [dailyList.id],
        });
      },
      [],
    );
    const stashAwareCount = runSelector<number>(
      db,
      function* () {
        return yield* notDoneTasksCountExceptDailiesAndStashCount({
          projectId: project.id,
          exceptDailyListIds: [dailyList.id],
        });
      },
      [],
    );

    expect(existingCount).toBe(2);
    expect(stashAwareCount).toBe(1);
  });

  it("excludes stashed tasks from the stash-aware overdue count only", () => {
    const db = createDB();
    const { project, section } = createProject(db);

    const overdueTask = createTask(db, section.id, "overdue-task");
    const stashedOverdueTask = createTask(
      db,
      section.id,
      "stashed-overdue-task",
    );
    const excludedDailyTask = createTask(db, section.id, "excluded-daily-task");

    const overdueList = syncDispatch(
      db,
      createDailyList({ dailyList: { date: "2026-04-17" } }),
    ) as DailyList;
    const stashedOverdueList = syncDispatch(
      db,
      createDailyList({ dailyList: { date: "2026-04-18" } }),
    ) as DailyList;
    const excludedList = syncDispatch(
      db,
      createDailyList({ dailyList: { date: "2026-04-16" } }),
    ) as DailyList;

    syncDispatch(
      db,
      addToDailyList({
        taskId: overdueTask.id,
        dailyListId: overdueList.id,
        position: "append",
      }),
    );
    syncDispatch(
      db,
      addToDailyList({
        taskId: stashedOverdueTask.id,
        dailyListId: stashedOverdueList.id,
        position: "append",
      }),
    );
    syncDispatch(
      db,
      addToDailyList({
        taskId: excludedDailyTask.id,
        dailyListId: excludedList.id,
        position: "append",
      }),
    );
    syncDispatch(
      db,
      addToStash({
        taskId: stashedOverdueTask.id,
        position: "append",
      }),
    );

    const currentDate = new Date("2026-04-19T12:00:00Z");
    const existingCount = runSelector<number>(
      db,
      function* () {
        return yield* overdueTasksCountExceptDailiesCount({
          projectId: project.id,
          exceptDailyListIds: [excludedList.id],
          currentDate: currentDate.getTime(),
        });
      },
      [],
    );
    const stashAwareCount = runSelector<number>(
      db,
      function* () {
        return yield* overdueTasksCountExceptDailiesAndStashCount({
          projectId: project.id,
          exceptDailyListIds: [excludedList.id],
          currentDate: currentDate.getTime(),
        });
      },
      [],
    );

    expect(existingCount).toBe(2);
    expect(stashAwareCount).toBe(1);
  });
});

describe("overdueTasksCountExceptDailiesCount timezone correctness", () => {
  const originalTZ = process.env.TZ;

  afterEach(() => {
    if (originalTZ === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = originalTZ;
    }
  });

  it("does not count a task scheduled for today as overdue in a timezone behind UTC", () => {
    process.env.TZ = "America/Los_Angeles";

    const db = createDB();
    const { project, section } = createProject(db);
    const todayTask = createTask(db, section.id, "today-task");

    const todayList = syncDispatch(
      db,
      createDailyList({ dailyList: { date: "2026-09-10" } }),
    ) as DailyList;
    syncDispatch(
      db,
      addToDailyList({
        taskId: todayTask.id,
        dailyListId: todayList.id,
        position: "append",
      }),
    );

    // "now" is local Sep 10 2026, 09:00 - the same calendar day as the list.
    const currentDate = new Date(2026, 8, 10, 9, 0);
    const overdueCount = runSelector<number>(
      db,
      function* () {
        return yield* overdueTasksCountExceptDailiesCount({
          projectId: project.id,
          exceptDailyListIds: [],
          currentDate: currentDate.getTime(),
        });
      },
      [],
    );

    expect(overdueCount).toBe(0);
  });
});
