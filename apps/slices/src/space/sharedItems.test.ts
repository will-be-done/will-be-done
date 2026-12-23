import { describe, expect, it } from "vitest";
import { DB, execSync, selectSync, syncDispatch } from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { richTextMarkdownToPlainText } from "../common/richText";
import { dbIdTrait } from "../traits";
import { addToDailyList } from "./dailyEntries";
import { createDailyList } from "./dailyLists";
import { projectSectionItems } from "./projectSectionItems";
import { inboxProjectId } from "./projects";
import { firstProjectSectionChild } from "./projectSections";
import { createTasksFromSharedItems, dailyWidgetSummary } from "./sharedItems";
import { createTask, updateTask } from "./tasks";
import { registeredSpaceSyncableTables } from "./syncMap";

function createDB() {
  const db = new DB(new BptreeInmemDriver(), {
    traits: [dbIdTrait("space", "a0000000-0000-4000-8000-000000000001")],
  });
  execSync(db.loadTables(registeredSpaceSyncableTables));
  return db;
}

const inboxItems = (db: DB) => {
  const projectId = selectSync(db, { selector: inboxProjectId, args: {} });
  const section = selectSync(db, {
    selector: firstProjectSectionChild,
    args: { projectId },
  });
  return selectSync(db, {
    selector: projectSectionItems,
    args: { projectSectionId: section!.id },
  });
};

describe("createTasksFromSharedItems", () => {
  it("puts shared items on top of the inbox once, newest first", () => {
    const db = createDB();
    const items = [
      { id: "s-2", title: "Article", url: "https://example.com", sharedAt: 2 },
      { id: "s-1", title: "Idea", text: "More lines", sharedAt: 1 },
    ];
    syncDispatch(db, createTasksFromSharedItems({ items }));
    syncDispatch(db, createTasksFromSharedItems({ items }));

    expect(
      inboxItems(db).map((item) => ({
        id: item.id,
        title: item.title,
        content: "content" in item ? item.content : undefined,
      })),
    ).toEqual([
      { id: "s-2", title: "Article", content: "https://example.com" },
      { id: "s-1", title: "Idea", content: "More lines" },
    ]);
  });

  it("keeps shared text literal instead of reading it as Markdown", () => {
    const db = createDB();
    syncDispatch(
      db,
      createTasksFromSharedItems({
        items: [
          {
            id: "s-1",
            title: "*important*",
            text: "# not a heading",
            sharedAt: 1,
          },
        ],
      }),
    );
    const [item] = inboxItems(db);
    expect(richTextMarkdownToPlainText(item!.title, "title")).toBe(
      "*important*",
    );
    expect(
      richTextMarkdownToPlainText(
        ("content" in item! && item.content) || "",
        "content",
      ),
    ).toBe("# not a heading");
  });
});

describe("dailyWidgetSummary", () => {
  it("lists a day's todo tasks before its done ones", () => {
    const db = createDB();
    const list = syncDispatch(
      db,
      createDailyList({ dailyList: { date: "2026-12-23" } }),
    );
    for (const id of ["a", "b", "c"]) {
      syncDispatch(
        db,
        createTask({
          task: { id, title: id, projectSectionId: "p", orderToken: id },
        }),
      );
      syncDispatch(
        db,
        addToDailyList({
          taskId: id,
          dailyListId: list.id,
          position: "append",
        }),
      );
    }
    syncDispatch(db, updateTask({ id: "a", task: { state: "done" } }));

    expect(
      selectSync(db, {
        selector: dailyWidgetSummary,
        args: { date: "2026-12-23" },
      }),
    ).toEqual({
      date: "2026-12-23",
      tasks: [
        { id: "b", title: "b", done: false },
        { id: "c", title: "c", done: false },
        { id: "a", title: "a", done: true },
      ],
      total: 3,
      doneCount: 1,
    });
    expect(
      selectSync(db, {
        selector: dailyWidgetSummary,
        args: { date: "2026-12-24" },
      }),
    ).toMatchObject({
      tasks: [],
      total: 0,
    });
  });
});
