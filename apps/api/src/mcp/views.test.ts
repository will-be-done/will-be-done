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
  type Task,
} from "@will-be-done/slices/space";
import { stashTodoPage } from "./views";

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
        ...done.map((t) => ({
          type: stashEntryType,
          id: `e-${t.id}`,
          taskId: t.id,
          orderToken: `a${t.id}`,
          createdAt: 0,
        })),
        ...todo.map((t) => ({
          type: stashEntryType,
          id: `e-${t.id}`,
          taskId: t.id,
          orderToken: "x",
          createdAt: 0,
        })),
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
