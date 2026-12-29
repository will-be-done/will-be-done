import { describe, expect, it } from "vitest";
import {
  DB,
  execSync,
  selectSync,
  syncDispatch,
  type HyperDB,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { currentUserTrait, dbIdTrait } from "../traits";
import { createItem, checklistItemChildren } from "./checklistItems";
import { appHandleDrop } from "./app";
import { addToDailyList, dailyEntryByTaskId } from "./dailyEntries";
import { createDailyList } from "./dailyLists";
import {
  convertNoteToTask,
  convertTaskToNote,
  createNoteNextToSectionItem,
  noteById,
} from "./notes";
import {
  createProjectSection,
  createTaskInSection,
  deleteProjectSections,
} from "./projectSections";
import {
  createTaskNextToSectionItem,
  projectSectionItems,
} from "./projectSectionItems";
import { addToStash, stashEntryByTaskId } from "./stashEntries";
import { taskById, updateTask } from "./tasks";
import { trashedTasks } from "./trash";
import { registeredSpaceSyncableTables } from "./syncMap";
import { type Note, type Task } from "./tables";

function createDB() {
  const db = new DB(new BptreeInmemDriver(), {
    traits: [dbIdTrait("space", "a0000000-0000-4000-8000-000000000001")],
  });
  execSync(db.loadTables(registeredSpaceSyncableTables));
  const section = syncDispatch(
    db,
    createProjectSection({
      position: "append",
      sectionDraft: {
        id: "section-1",
        title: "Section",
        projectId: "project-1",
      },
    }),
  );
  return { db, sectionId: section.id };
}

function addTask(db: HyperDB, projectSectionId: string, id: string) {
  return syncDispatch(
    db,
    createTaskInSection({
      projectSectionId,
      position: "append",
      taskAttrs: { id, title: `Title ${id}`, content: `Content ${id}` },
    }),
  ) as Task;
}

describe("notes", () => {
  it("records who created a task and keeps it across conversions", () => {
    const { db, sectionId } = createDB();
    const task = addTask(
      db.withTraits(currentUserTrait("creator", "assistant")),
      sectionId,
      "task-1",
    );
    expect(task).toMatchObject({
      createdBy: "creator",
      createdByAgent: "assistant",
    });
    expect(addTask(db, sectionId, "task-2")).not.toHaveProperty("createdBy");

    const converter = db.withTraits(currentUserTrait("converter"));
    const note = syncDispatch(
      converter,
      convertTaskToNote({ taskId: task.id }),
    );
    expect(note.createdBy).toBe("creator");
    const back = syncDispatch(
      converter,
      convertNoteToTask({ noteId: note.id }),
    );
    expect(back).toMatchObject({
      createdBy: "creator",
      createdByAgent: "assistant",
    });
    expect(
      syncDispatch(
        converter,
        createNoteNextToSectionItem({ itemId: back.id, position: "after" }),
      ),
    ).toMatchObject({ createdBy: "converter" });
  });

  it("keeps the sensitive mark across conversions", () => {
    const { db, sectionId } = createDB();
    const task = addTask(db, sectionId, "task-1");
    syncDispatch(db, updateTask({ id: task.id, task: { sensitive: true } }));
    const note = syncDispatch(db, convertTaskToNote({ taskId: task.id }));
    expect(note.sensitive).toBe(true);
    expect(
      syncDispatch(db, convertNoteToTask({ noteId: note.id })).sensitive,
    ).toBe(true);
  });

  it("converts a task to a note in place, dropping schedule, stash and checklist", () => {
    const { db, sectionId } = createDB();
    const task = addTask(db, sectionId, "task-1");
    const dailyList = syncDispatch(
      db,
      createDailyList({ dailyList: { date: "2026-11-02" } }),
    );
    syncDispatch(
      db,
      addToDailyList({
        taskId: task.id,
        dailyListId: dailyList.id,
        position: "append",
      }),
    );
    syncDispatch(db, addToStash({ taskId: task.id, position: "append" }));
    syncDispatch(
      db,
      createItem({ item: { parentId: task.id, parentType: "task" } }),
    );

    const note = syncDispatch(db, convertTaskToNote({ taskId: task.id }));

    expect(note).toMatchObject({
      type: "note",
      title: task.title,
      content: task.content,
      projectSectionId: task.projectSectionId,
      orderToken: task.orderToken,
      createdAt: task.createdAt,
    });
    expect(note.id).not.toBe(task.id);
    expect(
      selectSync(db, { selector: noteById, args: { id: note.id } }),
    ).toEqual(note);
    expect(
      selectSync(db, { selector: taskById, args: { id: task.id } }),
    ).toBeUndefined();
    expect(
      selectSync(db, {
        selector: dailyEntryByTaskId,
        args: { taskId: task.id },
      }),
    ).toBeUndefined();
    expect(
      selectSync(db, {
        selector: stashEntryByTaskId,
        args: { taskId: task.id },
      }),
    ).toBeUndefined();
    expect(
      selectSync(db, {
        selector: checklistItemChildren,
        args: { parentId: task.id, parentType: "task" },
      }),
    ).toEqual([]);
    expect(selectSync(db, { selector: trashedTasks, args: {} })).toEqual([]);
  });

  it("converts a done task to a note that shows in its section", () => {
    const { db, sectionId } = createDB();
    const task = addTask(db, sectionId, "task-1");
    syncDispatch(db, updateTask({ id: task.id, task: { state: "done" } }));

    const note = syncDispatch(db, convertTaskToNote({ taskId: task.id }));

    expect(
      selectSync(db, {
        selector: projectSectionItems,
        args: { projectSectionId: sectionId },
      }).map((item) => item.id),
    ).toEqual([note.id]);
  });

  it("converts a note back to a todo task in place", () => {
    const { db, sectionId } = createDB();
    const original = addTask(db, sectionId, "task-1");
    const note = syncDispatch(db, convertTaskToNote({ taskId: original.id }));

    const task = syncDispatch(db, convertNoteToTask({ noteId: note.id }));

    expect(task).toMatchObject({
      type: "task",
      state: "todo",
      title: note.title,
      content: note.content,
      projectSectionId: note.projectSectionId,
      orderToken: note.orderToken,
      createdAt: note.createdAt,
      templateId: null,
      templateDate: null,
    });
    expect(task.id).not.toBe(note.id);
    expect(
      selectSync(db, { selector: noteById, args: { id: note.id } }),
    ).toBeUndefined();
    expect(
      selectSync(db, { selector: taskById, args: { id: task.id } }),
    ).toEqual(task);
  });

  it("converts to the new ID the caller chose", () => {
    const { db, sectionId } = createDB();
    const original = addTask(db, sectionId, "task-1");

    expect(() =>
      syncDispatch(
        db,
        convertTaskToNote({ taskId: original.id, id: original.id }),
      ),
    ).toThrow("Conversion needs a new ID");
    const note = syncDispatch(
      db,
      convertTaskToNote({ taskId: original.id, id: "note-1" }),
    );
    expect(() =>
      syncDispatch(db, convertNoteToTask({ noteId: note.id, id: note.id })),
    ).toThrow("Conversion needs a new ID");
    const task = syncDispatch(
      db,
      convertNoteToTask({ noteId: note.id, id: "task-2" }),
    );

    expect(note.id).toBe("note-1");
    expect(task.id).toBe("task-2");
  });

  it("orders notes among section tasks", () => {
    const { db, sectionId } = createDB();
    const first = addTask(db, sectionId, "task-1");
    const middle = addTask(db, sectionId, "task-2");
    const last = addTask(db, sectionId, "task-3");

    const note: Note = syncDispatch(
      db,
      convertTaskToNote({ taskId: middle.id }),
    );

    expect(
      selectSync(db, {
        selector: projectSectionItems,
        args: { projectSectionId: sectionId },
      }).map((item) => item.id),
    ).toEqual([first.id, note.id, last.id]);
  });

  it("moves a note dropped onto a task in another section", () => {
    const { db, sectionId } = createDB();
    const otherSection = syncDispatch(
      db,
      createProjectSection({
        position: "append",
        sectionDraft: { title: "Other", projectId: "project-1" },
      }),
    );
    const note = syncDispatch(
      db,
      convertTaskToNote({ taskId: addTask(db, sectionId, "task-1").id }),
    );
    const first = addTask(db, otherSection.id, "task-2");
    const second = addTask(db, otherSection.id, "task-3");

    syncDispatch(
      db,
      appHandleDrop({
        id: second.id,
        modelType: "task",
        dropId: note.id,
        dropModelType: "note",
        edge: "top",
      }),
    );

    expect(
      selectSync(db, {
        selector: projectSectionItems,
        args: { projectSectionId: otherSection.id },
      }).map((item) => item.id),
    ).toEqual([first.id, note.id, second.id]);
  });

  it.each(["before", "after"] as const)(
    "creates an empty note %s a section item",
    (position) => {
      const { db, sectionId } = createDB();
      const first = addTask(db, sectionId, "task-1");
      const note = syncDispatch(
        db,
        convertTaskToNote({ taskId: addTask(db, sectionId, "task-2").id }),
      );
      const last = addTask(db, sectionId, "task-3");

      const created = syncDispatch(
        db,
        createNoteNextToSectionItem({ itemId: note.id, position }),
      );

      expect(created).toMatchObject({
        type: "note",
        title: "",
        projectSectionId: sectionId,
      });
      expect(
        selectSync(db, {
          selector: projectSectionItems,
          args: { projectSectionId: sectionId },
        }).map((item) => item.id),
      ).toEqual(
        position === "before"
          ? [first.id, created.id, note.id, last.id]
          : [first.id, note.id, created.id, last.id],
      );
    },
  );

  it.each(["before", "after"] as const)(
    "creates %s an item in the section it was moved out of",
    (position) => {
      const { db, sectionId } = createDB();
      const first = addTask(db, sectionId, "task-1");
      const moved = addTask(db, sectionId, "task-2");
      const last = addTask(db, sectionId, "task-3");
      const otherSection = syncDispatch(
        db,
        createProjectSection({
          position: "append",
          sectionDraft: { title: "Other", projectId: "project-2" },
        }),
      );
      syncDispatch(
        db,
        updateTask({
          id: moved.id,
          task: { projectSectionId: otherSection.id },
        }),
      );

      const task = syncDispatch(
        db,
        createTaskNextToSectionItem({
          itemId: moved.id,
          position,
          projectSectionId: sectionId,
        }),
      );
      const note = syncDispatch(
        db,
        createNoteNextToSectionItem({
          itemId: moved.id,
          position,
          projectSectionId: sectionId,
        }),
      );

      const ids = selectSync(db, {
        selector: projectSectionItems,
        args: { projectSectionId: sectionId },
      }).map((item) => item.id);
      expect(ids[0]).toBe(first.id);
      expect(ids.slice(1, 3).sort()).toEqual([task.id, note.id].sort());
      expect(ids[3]).toBe(last.id);
    },
  );

  it("deletes notes with their section", () => {
    const { db, sectionId } = createDB();
    const task = addTask(db, sectionId, "task-1");
    const note = syncDispatch(db, convertTaskToNote({ taskId: task.id }));

    syncDispatch(db, deleteProjectSections({ ids: [sectionId] }));

    expect(
      selectSync(db, { selector: noteById, args: { id: note.id } }),
    ).toBeUndefined();
  });
});
