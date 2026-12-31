import { expect, test } from "bun:test";
import {
  createAction,
  DB,
  execSync,
  insert,
  selectSync,
  SubscribableDB,
  syncDispatch,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import {
  stashEntriesTable,
  stashEntryType,
  tasksTable,
  taskType,
  trashedTasksTable,
  trashedTaskType,
  type StashEntry,
  type TrashedTaskRow,
  type Task,
} from "@will-be-done/slices/space";
import { stashTodoPage, trashPage } from "./views";

const entry = (taskId: string, orderToken: string): StashEntry => ({
  type: stashEntryType,
  id: `e-${taskId}`,
  taskId,
  orderToken,
  createdAt: 0,
});

const task = (id: string, state: "todo" | "done"): Task => ({
  type: taskType,
  id,
  title: id,
  state,
  projectSectionId: "section",
  orderToken: id,
  lastToggledAt: 0,
  createdAt: 0,
  templateId: null,
  templateDate: null,
});

test("stash paging keeps entries that share a token across a page edge", () => {
  const db = new SubscribableDB(new DB(new BptreeInmemDriver()));
  execSync(db.loadTables([tasksTable, stashEntriesTable]));
  // 199 done entries fill the first page with one of two todo entries at "x".
  const done = Array.from({ length: 199 }, (_, i) =>
    task(`d${String(i).padStart(3, "0")}`, "done"),
  );
  const todo = [task("t1", "todo"), task("t2", "todo")];
  const seed = createAction({})({
    name: "seed",
    args: {},
    handler: function* () {
      yield* insert(tasksTable, [...done, ...todo]);
      yield* insert(stashEntriesTable, [
        ...done.map((t) => entry(t.id, `a${t.id}`)),
        ...todo.map((t) => entry(t.id, "x")),
      ]);
    },
  });
  syncDispatch(db, seed({}));

  const page = selectSync(db, {
    selector: stashTodoPage,
    args: { limit: 100 },
  });
  expect(page.tasks.map((t) => t.id).sort()).toEqual(["t1", "t2"]);
  expect(page.hasMore).toBe(false);
});

test("trash pages continue past rows trashed at the same moment", () => {
  const db = new SubscribableDB(new DB(new BptreeInmemDriver()));
  execSync(db.loadTables([trashedTasksTable]));
  const trashed = (id: string, trashedAt: number): TrashedTaskRow => ({
    type: trashedTaskType,
    id,
    trashedAt,
    snapshot: JSON.stringify({
      task: task(id, "todo"),
      checklistItems: [],
      dailyEntry: null,
      stashEntry: null,
    }),
  });
  const seed = createAction({})({
    name: "seed",
    args: {},
    handler: function* () {
      yield* insert(trashedTasksTable, [
        trashed("a", 1),
        trashed("b", 2),
        trashed("c", 2),
        trashed("d", 3),
      ]);
    },
  });
  syncDispatch(db, seed({}));

  const read = (cursor: { trashedAt: number; id: string } | null) =>
    selectSync(db, { selector: trashPage, args: { limit: 2, cursor } });
  const first = read(null);
  expect(first.map((row) => row.id)).toEqual(["d", "c", "b"]);
  const { trashedAt, id } = first[1]!;
  const second = read({ trashedAt, id });
  expect(second.map((row) => row.id)).toEqual(["b", "a"]);
});
