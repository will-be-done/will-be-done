import { ensureInlineAttachmentLinks } from "./attachments";
import {
  deleteRows,
  insert,
  selectFrom,
  upsert,
  v,
  type SelectorGenerator,
  type ActionGenerator,
} from "@will-be-done/hyperdb";
import { action, selector } from "../builders";
import {
  generateOrderTokenPositioned,
  normalizeOrderPosition,
  orderPositionArg,
} from "./utils";
import { registerModelSlice } from "./maps";
import { uuidv7 } from "uuidv7";
import { appById, appCanDrop } from "./app";
import { deleteItemsByIds } from "./items";
import {
  firstProjectSectionItem,
  lastProjectSectionItem,
  projectSectionItemByIdOrDefault,
  projectSectionItemIds,
} from "./projectSectionItems";
import { projectById, projectByIdOrDefault } from "./projects";
import { createTask, taskById, updateTask } from "./tasks";
import { updateTemplate } from "./taskTemplates";
import { updateNote } from "./notes";
import { defaultProject } from "./projects";
import { generateJitteredKeyBetween } from "fractional-indexing-jittered";
import { createdByField, genUUIDV5 } from "../traits";
import {
  projectSectionType,
  projectSectionsTable,
  ProjectSection,
  tasksTable,
  Task,
  possibleModelType,
  Project,
  isTask,
  isTaskTemplate,
  isNote,
  isDailyEntry,
  isProjectSection,
  taskTemplatesTable,
  notesTable,
  Note,
  noteType,
  projectsTable,
} from "./tables";

export const defaultProjectSection: ProjectSection = {
  type: projectSectionType,
  id: "abeee7aa-8bf4-4a5f-9167-ce42ad6187b6",
  title: "",
  projectId: "",
  orderToken: "",
  createdAt: 0,
};

export const projectSectionById = selector({
  name: "projectSectionById",
  args: { id: v.string() },
  handler: function* projectSectionById({ id }) {
    const tasks = yield* selectFrom(projectSectionsTable, "byId")
      .where((q) => q.eq("id", id))
      .limit(1);

    return tasks[0] as ProjectSection | undefined;
  },
});

export const projectSectionByIdOrDefault = selector({
  name: "projectSectionByIdOrDefault",
  args: { id: v.string() },
  handler: function* projectSectionByIdOrDefault({ id }) {
    return (yield* projectSectionById({ id })) || defaultProjectSection;
  },
});

export const allProjectSections = selector({
  name: "allProjectSections",
  args: {},
  handler: function* allProjectSections() {
    const tasks = yield* selectFrom(
      projectSectionsTable,
      "byProjectIdOrderToken",
    );
    return tasks;
  },
});

export const inboxProjectSectionId = selector({
  name: "inboxProjectSectionId",
  args: {},
  handler: function* inboxProjectSectionId() {
    // Keep the historical UUID namespace stable so existing inbox sections
    // retain their identity after the ProjectCategory -> ProjectSection rename.
    return yield* genUUIDV5("projectCategory", "inbox");
  },
});

export const projectSectionsByProjectIds = selector({
  name: "projectSectionsByProjectIds",
  args: { projectIds: v.array(v.string()) },
  handler: function* projectSectionsByProjectIds({ projectIds }) {
    const sections = yield* selectFrom(
      projectSectionsTable,
      "byProjectIdOrderToken",
    ).where((q) => projectIds.map((id) => q.eq("projectId", id)));
    return sections;
  },
});

export const projectSectionsByProjectId = selector({
  name: "projectSectionsByProjectId",
  args: { projectId: v.string() },
  handler: function* projectSectionsByProjectId({ projectId }) {
    return yield* projectSectionsByProjectIds({ projectIds: [projectId] });
  },
});

export const projectOfProjectSection = selector({
  name: "projectOfProjectSection",
  args: { projectSectionId: v.string() },
  handler: function* projectOfProjectSection({
    projectSectionId,
  }): SelectorGenerator<Project | undefined> {
    const section = yield* projectSectionById({ id: projectSectionId });
    if (!section) return undefined;

    return yield* projectById({ id: section.projectId });
  },
});

export const projectOfProjectSectionOrDefault = selector({
  name: "projectOfProjectSectionOrDefault",
  args: { projectSectionId: v.string() },
  handler: function* projectOfProjectSectionOrDefault({
    projectSectionId,
  }): SelectorGenerator<Project> {
    const section = yield* projectSectionById({ id: projectSectionId });
    if (!section) return defaultProject;

    return yield* projectByIdOrDefault({ id: section.projectId });
  },
});

export const projectsOfProjectSections = selector({
  name: "projectsOfProjectSections",
  args: { projectSectionIds: v.array(v.string()) },
  handler: function* projectsOfProjectSections({
    projectSectionIds,
  }): SelectorGenerator<Record<string, Project>> {
    if (projectSectionIds.length === 0) return {};
    const sections = yield* selectFrom(projectSectionsTable, "byId").where(
      (q) => projectSectionIds.map((id) => q.eq("id", id)),
    );
    const projectIds = [...new Set(sections.map((s) => s.projectId))];
    const projects =
      projectIds.length > 0
        ? yield* selectFrom(projectsTable, "byId").where((q) =>
            projectIds.map((id) => q.eq("id", id)),
          )
        : [];
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const projectIdBySection = new Map(
      sections.map((s) => [s.id, s.projectId]),
    );
    return Object.fromEntries(
      projectSectionIds.map((id) => {
        const projectId = projectIdBySection.get(id);
        return [
          id,
          (projectId && projectById.get(projectId)) || defaultProject,
        ];
      }),
    );
  },
});

export const firstProjectSectionChild = selector({
  name: "firstProjectSectionChild",
  args: { projectId: v.string() },
  handler: function* firstProjectSectionChild({ projectId }) {
    return (yield* projectSectionsByProjectId({ projectId }))[0] as
      | ProjectSection
      | undefined;
  },
});

export const lastProjectSectionChild = selector({
  name: "lastProjectSectionChild",
  args: { projectId: v.string() },
  handler: function* lastProjectSectionChild({ projectId }) {
    const result = yield* projectSectionsByProjectId({ projectId });
    if (result.length === 0) return undefined as ProjectSection | undefined;

    return result[result.length - 1] as ProjectSection | undefined;
  },
});

export const updateProjectSection = action({
  name: "updateProjectSection",
  args: {
    projectSectionId: v.string(),
    section: v.partial(projectSectionsTable.v()),
  },
  handler: function* updateProjectSection({
    projectSectionId,
    section,
  }): ActionGenerator<void> {
    const sectionInState = yield* projectSectionById({ id: projectSectionId });
    if (!sectionInState) throw new Error("Section not found");

    yield* upsert(projectSectionsTable, [{ ...sectionInState, ...section }]);
  },
});

export const projectSectionSiblings = selector({
  name: "projectSectionSiblings",
  args: { projectSectionId: v.string() },
  handler: function* projectSectionSiblings({ projectSectionId }) {
    const item = yield* projectSectionById({ id: projectSectionId });
    if (!item)
      return [undefined, undefined] as [
        ProjectSection | undefined,
        ProjectSection | undefined,
      ];

    const sortedProjectSections = yield* selectFrom(
      projectSectionsTable,
      "byProjectIdOrderToken",
    ).where((q) => q.eq("projectId", item.projectId));

    const index = sortedProjectSections.findIndex(
      (p) => p.id === projectSectionId,
    );

    const beforeId =
      index > 0 ? sortedProjectSections[index - 1].id : undefined;
    const afterId =
      index < sortedProjectSections.length - 1
        ? sortedProjectSections[index + 1].id
        : undefined;

    const before = beforeId
      ? yield* projectSectionByIdOrDefault({ id: beforeId })
      : undefined;
    const after = afterId
      ? yield* projectSectionByIdOrDefault({ id: afterId })
      : undefined;

    return [before, after] as [
      ProjectSection | undefined,
      ProjectSection | undefined,
    ];
  },
});

export const moveLeft = action({
  name: "moveLeft",
  args: { projectSectionId: v.string() },
  handler: function* moveLeft({ projectSectionId }): ActionGenerator<void> {
    const [up] = yield* projectSectionSiblings({ projectSectionId });
    const [up2] = up
      ? yield* projectSectionSiblings({ projectSectionId: up?.id })
      : [undefined, undefined];

    if (!up) return;

    yield* updateProjectSection({
      projectSectionId,
      section: {
        orderToken: generateJitteredKeyBetween(
          up2?.orderToken || null,
          up.orderToken,
        ),
      },
    });
  },
});

export const moveRight = action({
  name: "moveRight",
  args: { projectSectionId: v.string() },
  handler: function* moveRight({ projectSectionId }): ActionGenerator<void> {
    const [_up, down] = yield* projectSectionSiblings({ projectSectionId });
    const [_up2, down2] = down
      ? yield* projectSectionSiblings({ projectSectionId: down?.id })
      : [undefined, undefined];

    if (!down) return;

    yield* updateProjectSection({
      projectSectionId,
      section: {
        orderToken: generateJitteredKeyBetween(
          down.orderToken,
          down2?.orderToken || null,
        ),
      },
    });
  },
});

export const createProjectSection = action({
  name: "createProjectSection",
  args: {
    sectionDraft: v.required(v.partial(projectSectionsTable.v()), [
      "title",
      "projectId",
    ]),
    position: orderPositionArg,
  },
  handler: function* createProjectSection({
    sectionDraft,
    position,
  }): ActionGenerator<ProjectSection> {
    const orderToken = yield* generateOrderTokenPositioned(
      sectionDraft.projectId,
      {
        firstChild: (projectId) => firstProjectSectionChild({ projectId }),
        lastChild: (projectId) => lastProjectSectionChild({ projectId }),
      },
      normalizeOrderPosition(position),
    );

    const id = sectionDraft.id || uuidv7();

    const section: ProjectSection = {
      type: projectSectionType,
      id,
      title: sectionDraft.title,
      projectId: sectionDraft.projectId,
      orderToken: orderToken,
      createdAt: Date.now(),
      ...(yield* createdByField()),
    };

    yield* insert(projectSectionsTable, [section]);

    return section;
  },
});

export const createTaskInSection = action({
  name: "createTaskInSection",
  args: {
    projectSectionId: v.string(),
    position: orderPositionArg,
    taskAttrs: v.optional(v.partial(tasksTable.v())),
  },
  handler: function* createTaskInSection({
    projectSectionId,
    position,
    taskAttrs,
  }): ActionGenerator<Task> {
    const orderToken = yield* generateOrderTokenPositioned(
      projectSectionId,
      {
        firstChild: (projectSectionId) =>
          firstProjectSectionItem({ projectSectionId }),
        lastChild: (projectSectionId) =>
          lastProjectSectionItem({ projectSectionId }),
      },
      normalizeOrderPosition(position),
    );

    return yield* createTask({
      task: {
        ...taskAttrs,
        orderToken: orderToken,
        projectSectionId: projectSectionId,
      },
    });
  },
});

export const createNoteInSection = action({
  name: "createNoteInSection",
  args: {
    projectSectionId: v.string(),
    position: orderPositionArg,
    noteAttrs: v.optional(v.partial(notesTable.v())),
  },
  handler: function* createNoteInSection({
    projectSectionId,
    position,
    noteAttrs,
  }): ActionGenerator<Note> {
    const orderToken = yield* generateOrderTokenPositioned(
      projectSectionId,
      {
        firstChild: (projectSectionId) =>
          firstProjectSectionItem({ projectSectionId }),
        lastChild: (projectSectionId) =>
          lastProjectSectionItem({ projectSectionId }),
      },
      normalizeOrderPosition(position),
    );

    const note: Note = {
      type: noteType,
      id: uuidv7(),
      title: "",
      createdAt: Date.now(),
      ...(yield* createdByField()),
      ...noteAttrs,
      orderToken,
      projectSectionId,
    };
    yield* insert(notesTable, [note]);
    yield* ensureInlineAttachmentLinks(noteType, note.id, note);
    return note;
  },
});

export const deleteProjectSections = action({
  name: "deleteProjectSections",
  args: { ids: v.array(v.string()) },
  handler: function* deleteProjectSections({ ids }): ActionGenerator<void> {
    const idsToDelete: string[] = [];

    for (const projectSectionId of ids) {
      const templatesIds = (yield* selectFrom(
        taskTemplatesTable,
        "byProjectSectionIdOrderStates",
      ).where((q) => q.eq("projectSectionId", projectSectionId))).map(
        (t) => t.id,
      );

      const taskIds = (yield* selectFrom(
        tasksTable,
        "byProjectSectionIdOrderStates",
      ).where((q) =>
        q.eq("projectSectionId", projectSectionId).eq("state", "todo"),
      )).map((t) => t.id);

      const doneTaskIds = (yield* selectFrom(
        tasksTable,
        "byProjectSectionIdOrderStates",
      ).where((q) =>
        q.eq("projectSectionId", projectSectionId).eq("state", "done"),
      )).map((t) => t.id);

      const noteIds = (yield* selectFrom(
        notesTable,
        "byProjectSectionIdOrder",
      ).where((q) => q.eq("projectSectionId", projectSectionId))).map(
        (n) => n.id,
      );

      idsToDelete.push(...templatesIds);
      idsToDelete.push(...noteIds);
      idsToDelete.push(...taskIds);
      idsToDelete.push(...doneTaskIds);
    }

    if (idsToDelete.length > 0) {
      yield* deleteItemsByIds({ ids: idsToDelete });
    }

    yield* deleteRows(projectSectionsTable, ids);
  },
});

export const projectSectionHandleDrop = action({
  name: "projectSectionHandleDrop",
  args: {
    projectSectionId: v.string(),
    dropId: v.string(),
    dropModelType: possibleModelType,
    edge: v.union(v.literal("top"), v.literal("bottom")),
  },
  handler: function* projectSectionHandleDrop({
    projectSectionId,
    dropId,
    dropModelType,
    edge,
  }): ActionGenerator<void> {
    const dropItem = yield* appById({
      id: dropId,
      modelType: dropModelType,
    });
    if (!dropItem) return;

    if (isProjectSection(dropItem)) {
      const target = yield* projectSectionById({ id: projectSectionId });
      if (!target || target.projectId !== dropItem.projectId) return;

      const [before, after] = yield* projectSectionSiblings({
        projectSectionId,
      });
      yield* updateProjectSection({
        projectSectionId: dropItem.id,
        section: {
          orderToken:
            edge === "top"
              ? generateJitteredKeyBetween(
                  before?.orderToken || null,
                  target.orderToken,
                )
              : generateJitteredKeyBetween(
                  target.orderToken,
                  after?.orderToken || null,
                ),
        },
      });
      return;
    }

    const childrenIds = yield* projectSectionItemIds({
      projectSectionId: projectSectionId,
    });
    let orderToken: string;
    if (childrenIds.length === 0) {
      orderToken = generateJitteredKeyBetween(null, null);
    } else if (edge === "top") {
      const first = yield* projectSectionItemByIdOrDefault({
        id: childrenIds[0],
      });
      orderToken = generateJitteredKeyBetween(null, first.orderToken || null);
    } else {
      const last = yield* projectSectionItemByIdOrDefault({
        id: childrenIds[childrenIds.length - 1],
      });
      orderToken = generateJitteredKeyBetween(last.orderToken || null, null);
    }

    if (isTask(dropItem)) {
      yield* updateTask({
        id: dropItem.id,
        task: {
          projectSectionId: projectSectionId,
          orderToken,
        },
      });
    } else if (isTaskTemplate(dropItem)) {
      yield* updateTemplate({
        id: dropItem.id,
        template: {
          projectSectionId: projectSectionId,
          orderToken,
        },
      });
    } else if (isNote(dropItem)) {
      yield* updateNote({
        id: dropItem.id,
        note: {
          projectSectionId: projectSectionId,
          orderToken,
        },
      });
    } else if (isDailyEntry(dropItem)) {
      // When dropping a entry onto a section, move the underlying task
      const task = yield* taskById({ id: dropItem.taskId });
      if (task) {
        yield* updateTask({
          id: task.id,
          task: {
            projectSectionId: projectSectionId,
            orderToken,
          },
        });
        // Keep the entry in the daily list
      }
    }
  },
});

export const projectSectionCanDrop = selector({
  name: "projectSectionCanDrop",
  args: {
    _projectSectionId: v.string(),
    dropId: v.string(),
    dropModelType: possibleModelType,
  },
  handler: function* projectSectionCanDrop({
    _projectSectionId,
    dropId,
    dropModelType,
  }): SelectorGenerator<boolean> {
    // App drops unwrap stash entries before calling the item handler.
    if (dropModelType === "stashEntry") return false;

    return yield* appCanDrop({
      id: _projectSectionId,
      modelType: projectSectionType,
      dropId,
      dropModelType,
    });
  },
});

const projectSectionsSlice = {
  byId: projectSectionById,
  delete: deleteProjectSections,
  handleDrop: projectSectionHandleDrop,
  canDrop: projectSectionCanDrop,
};

registerModelSlice(
  projectSectionsSlice,
  projectSectionsTable,
  projectSectionType,
);
