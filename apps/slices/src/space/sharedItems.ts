import { v } from "@will-be-done/hyperdb";
import { action, selector } from "../builders";
import {
  plainTextToRichTextMarkdown,
  richTextMarkdownToPlainText,
} from "../common/richText";
import { dailyListByDate } from "./dailyLists";
import { dailyListTasksByState } from "./dailyEntries";
import { sectionForNewItem } from "./mindmaps";
import { createTaskInSection } from "./projectSections";
import { tasksByIds } from "./tasks";

const sharedItemArg = v.object({
  id: v.string(),
  title: v.string(),
  text: v.optional(v.string()),
  url: v.optional(v.string()),
  sharedAt: v.number(),
});

// Items shared into the iOS app become inbox tasks, newest on top. The task
// takes the shared item's ID, so draining the queue again after a crash
// creates nothing twice.
export const createTasksFromSharedItems = action({
  name: "createTasksFromSharedItems",
  args: { items: v.array(sharedItemArg) },
  handler: function* createTasksFromSharedItems({ items }) {
    if (items.length === 0) return [];
    const existing = new Set(
      (yield* tasksByIds({ ids: items.map((item) => item.id) })).map(
        (task) => task.id,
      ),
    );
    const projectSectionId = yield* sectionForNewItem(undefined);
    const created = [];
    for (const item of [...items].sort((a, b) => a.sharedAt - b.sharedAt)) {
      if (existing.has(item.id)) continue;
      // Shared text is plain; the URL stays raw so it reads as a link.
      const content = [
        item.text && plainTextToRichTextMarkdown(item.text, "content"),
        item.url,
      ]
        .filter(Boolean)
        .join("\n\n");
      created.push(
        yield* createTaskInSection({
          projectSectionId,
          position: "prepend",
          taskAttrs: {
            id: item.id,
            title: plainTextToRichTextMarkdown(item.title, "title"),
            ...(content ? { content } : {}),
            createdAt: item.sharedAt,
          },
        }),
      );
      existing.add(item.id);
    }
    return created;
  },
});

const widgetTaskLimit = 20;

// What the iOS Today widget shows for a date: todo tasks in list order, then
// done ones, at most widgetTaskLimit.
export const dailyWidgetSummary = selector({
  name: "dailyWidgetSummary",
  args: { date: v.string() },
  handler: function* dailyWidgetSummary({ date }) {
    const list = yield* dailyListByDate({ date });
    if (!list) return { date, tasks: [], total: 0, doneCount: 0 };
    const todo = yield* dailyListTasksByState({
      dailyListId: list.id,
      state: "todo",
    });
    const done = yield* dailyListTasksByState({
      dailyListId: list.id,
      state: "done",
    });
    const tasks = [...todo, ...done].slice(0, widgetTaskLimit).map((task) => ({
      id: task.id,
      title: richTextMarkdownToPlainText(task.title, "title"),
      done: task.state === "done",
    }));
    return {
      date,
      tasks,
      total: todo.length + done.length,
      doneCount: done.length,
    };
  },
});
