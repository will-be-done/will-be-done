import {
  deleteRows,
  insert,
  selectFrom,
  upsert,
  v,
} from "@will-be-done/hyperdb";
import { action, selector } from "../builders";
import { uuidv7 } from "uuidv7";
import { RRule } from "rrule";
import { appById, appCanDrop } from "./app";
import {
  copyItems,
  deleteForParents,
  checklistItemCanDropOnParent,
  checklistItemHandleDropOnParent,
} from "./checklistItems";
import { createEntryInDailyList, dailyEntryByTaskId } from "./dailyEntries";
import {
  createTaskAfterSectionItem,
  projectSectionItemSiblings,
} from "./projectSectionItems";
import { firstProjectSectionChild } from "./projectSections";
import {
  deleteTasks,
  taskById,
  taskIdsOfTemplateId,
  updateTask,
} from "./tasks";
import { registerModelSlice } from "./maps";
import { updateNote } from "./notes";
import { syncItemRichText } from "./richTextItems";
import {
  copyItemAttachments,
  moveItemAttachments,
  deleteItemAttachmentLinks,
  ensureInlineAttachmentLinks,
  withAutoCoverAttachment,
} from "./attachments";
import { deleteItemComments, moveItemComments } from "./comments";
import { createdByField, genUUIDV5, keepCreatedBy } from "../traits/";
import {
  assertValidTaskDuration,
  assertValidTaskTime,
  generateKeyPositionedBetween,
  getDMY,
} from "./utils";
import {
  taskType,
  tasksTable,
  taskTemplateType,
  taskTemplatesTable,
  Task,
  TaskTemplate,
  possibleModelType,
  isTaskTemplate,
  isTask,
  isDailyEntry,
  isNote,
  keepSensitive,
} from "./tables";

export const defaultTaskTemplate: TaskTemplate = {
  type: taskTemplateType,
  id: "default-template-id",
  title: "default template",
  orderToken: "",
  repeatRule: "",
  repeatRuleDtStart: 0,
  createdAt: 0,
  lastGeneratedAt: 0,
  projectSectionId: "abeee7aa-8bf4-4a5f-9167-ce42ad6187b6",
};

// Template utility functions
const genTaskId = selector({
  name: "genTaskId",
  args: {
    taskTemplateId: v.string(),
    epoch: v.number(),
  },
  handler: function* genTaskId({ taskTemplateId, epoch }) {
    return yield* genUUIDV5(taskType, taskTemplateId + "_" + epoch);
  },
});

const templateToTask = selector({
  name: "templateToTask",
  args: {
    tmpl: taskTemplatesTable.v(),
    epoch: v.number(),
  },
  handler: function* templateToTask({ tmpl, epoch }) {
    return {
      type: "task",
      id: yield* genTaskId({
        taskTemplateId: tmpl.id,
        epoch,
      }),
      title: tmpl.title,
      content: "",
      state: "todo",
      projectSectionId: tmpl.projectSectionId,
      orderToken: tmpl.orderToken,
      lastToggledAt: epoch,
      nature: tmpl.nature,
      createdAt: epoch,
      ...keepCreatedBy(tmpl),
      ...keepSensitive(tmpl),
      templateId: tmpl.id,
      templateDate: epoch,
      ...(tmpl.durationMinutes == null
        ? {}
        : { durationMinutes: tmpl.durationMinutes }),
      ...(tmpl.coverAttachmentId === undefined
        ? {}
        : { coverAttachmentId: tmpl.coverAttachmentId }),
    } satisfies Task;
  },
});

// RRule utility functions
function toUTC(date: Date): Date {
  const timezoneOffset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - timezoneOffset);
}

function fromUTC(date: Date): Date {
  // Use the offset in force at the resulting local time, which differs from
  // the one at `date` when a DST change falls between them.
  const guess = new Date(date.getTime() + date.getTimezoneOffset() * 60000);
  return new Date(date.getTime() + guess.getTimezoneOffset() * 60000);
}

const defaultRule = "FREQ=DAILY;INTERVAL=1";
const MAX_GENERATION_WINDOW_MS = 14 * 24 * 60 * 60 * 1000; // 2 weeks

type RecurrenceRange = {
  from: Date;
  to: Date;
};

type RecurrencePolicy = {
  dtstart: Date;
  inclusiveBetween: boolean;
  canonicalizeRange: (fromDate: Date, toDate: Date) => RecurrenceRange;
  canonicalizeGenerationRange: (
    fromDate: Date,
    toDate: Date,
  ) => RecurrenceRange;
  occurrenceEpoch: (date: Date) => number;
};

// Daily-or-coarser epochs are abstract UTC wall-clock days; sub-daily epochs
// are already real instants (see occurrenceEpoch), so only the former shift.
function occurrenceDMY(template: TaskTemplate | undefined, epoch: number) {
  const date = new Date(epoch);
  return getDMY(
    template && isDailyOrCoarser(template.repeatRule) ? fromUTC(date) : date,
  );
}

/** Get the dtstart epoch for a template, falling back to createdAt for legacy templates */
function getTemplateDtStart(template: TaskTemplate): number {
  return template.repeatRuleDtStart || template.createdAt;
}

function createRuleFromString(ruleString: string): RRule {
  return RRule.fromString(ruleString.trim());
}

export function isValidTaskTemplateRule(ruleString: string): boolean {
  try {
    createRuleFromString(ruleString);
    return true;
  } catch {
    return false;
  }
}

function createRuleWithDtstart(ruleString: string, dtstart: Date): RRule {
  const options = RRule.parseString(ruleString.trim());
  return new RRule({ ...options, dtstart });
}

/** Returns true for DAILY, WEEKLY, MONTHLY, YEARLY frequencies */
export function isDailyOrCoarser(ruleString: string): boolean {
  const options = RRule.parseString(ruleString.trim());
  return options.freq !== undefined && options.freq <= RRule.DAILY;
}

function startOfAbstractDay(date: Date): Date {
  const dayStart = new Date(date);
  dayStart.setUTCHours(0, 0, 0, 0);
  return dayStart;
}

/**
 * Builds a single recurrence policy so dtstart, query windows, and task IDs all
 * use the same time model.
 */
function buildRecurrencePolicy(template: TaskTemplate): RecurrencePolicy {
  const baseDtstart = toUTC(new Date(getTemplateDtStart(template)));

  if (isDailyOrCoarser(template.repeatRule)) {
    const dtstart = startOfAbstractDay(baseDtstart);

    return {
      dtstart,
      inclusiveBetween: true,
      canonicalizeRange: (fromDate: Date, toDate: Date) => {
        const from = toUTC(new Date(fromDate));
        const to = toUTC(new Date(toDate));
        return { from, to };
      },
      canonicalizeGenerationRange: (fromDate: Date, toDate: Date) => {
        const from = startOfAbstractDay(toUTC(new Date(fromDate)));
        const to = toUTC(new Date(toDate));
        return {
          from: from < dtstart ? new Date(dtstart.getTime()) : from,
          to,
        };
      },
      occurrenceEpoch: (date: Date) => date.getTime(),
    };
  }

  return {
    dtstart: baseDtstart,
    inclusiveBetween: false,
    canonicalizeRange: (fromDate: Date, toDate: Date) => ({
      from: toUTC(new Date(fromDate)),
      to: toUTC(new Date(toDate)),
    }),
    canonicalizeGenerationRange: (fromDate: Date, toDate: Date) => ({
      from: toUTC(new Date(fromDate)),
      to: toUTC(new Date(toDate)),
    }),
    occurrenceEpoch: (date: Date) => fromUTC(date).getTime(),
  };
}

function occurrenceEpochs(
  rule: RRule,
  range: RecurrenceRange,
  policy: RecurrencePolicy,
) {
  // A timezone offset change can map two floating occurrences to one task ID.
  return new Set(
    rule
      .between(range.from, range.to, policy.inclusiveBetween)
      .map(policy.occurrenceEpoch),
  );
}

// Selectors
export const taskTemplateAllIds = selector({
  name: "taskTemplateAllIds",
  args: {},
  handler: function* taskTemplateAllIds() {
    const templates = yield* selectFrom(taskTemplatesTable, "byIds").where(
      (q) => q,
    );
    return templates.map((p) => p.id);
  },
});

export const taskTemplateById = selector({
  name: "taskTemplateById",
  args: { id: v.string() },
  handler: function* taskTemplateById({ id }: { id: string }) {
    const templates = yield* selectFrom(taskTemplatesTable, "byId")
      .where((q) => q.eq("id", id))
      .limit(1);
    return templates[0] as TaskTemplate | undefined;
  },
});

export const taskTemplateByIdOrDefault = selector({
  name: "taskTemplateByIdOrDefault",
  args: { id: v.string() },
  handler: function* taskTemplateByIdOrDefault({ id }: { id: string }) {
    const templates = yield* selectFrom(taskTemplatesTable, "byId")
      .where((q) => q.eq("id", id))
      .limit(1);
    return (templates[0] as TaskTemplate | undefined) ?? defaultTaskTemplate;
  },
});

export const allTaskTemplates = selector({
  name: "allTaskTemplates",
  args: {},
  handler: function* allTaskTemplates() {
    const templates = yield* selectFrom(
      taskTemplatesTable,
      "byProjectSectionIdOrderStates",
    );
    return templates;
  },
});

export const taskTemplateIds = selector({
  name: "taskTemplateIds",
  args: {},
  handler: function* taskTemplateIds() {
    const templates = yield* allTaskTemplates({});
    return templates.map((t) => t.id);
  },
});

export const taskTemplateRule = selector({
  name: "taskTemplateRule",
  args: { id: v.string() },
  handler: function* taskTemplateRule({ id }: { id: string }) {
    const template = yield* taskTemplateByIdOrDefault({ id });
    return createRuleFromString(template.repeatRule);
  },
});

export const taskTemplateRuleText = selector({
  name: "taskTemplateRuleText",
  args: { id: v.string() },
  handler: function* taskTemplateRuleText({ id }: { id: string }) {
    const r = yield* taskTemplateRule({ id });
    return r.toText();
  },
});

export const taskTemplateNewTasksInRange = selector({
  name: "taskTemplateNewTasksInRange",
  args: {
    fromDate: v.number(),
    toDate: v.number(),
  },
  handler: function* taskTemplateNewTasksInRange({ fromDate, toDate }) {
    const from = new Date(fromDate);
    const to = new Date(toDate);
    const templates = yield* allTaskTemplates({});
    const newTasks: Task[] = [];

    for (const template of templates) {
      const policy = buildRecurrencePolicy(template);
      const r = createRuleWithDtstart(template.repeatRule, policy.dtstart);
      const range = policy.canonicalizeRange(from, to);
      for (const epoch of occurrenceEpochs(r, range, policy)) {
        const taskId = yield* genTaskId({
          taskTemplateId: template.id,
          epoch,
        });
        const existingTask = yield* taskById({ id: taskId });
        if (!existingTask) {
          newTasks.push(
            yield* templateToTask({
              tmpl: template,
              epoch,
            }),
          );
        }
      }
    }

    return newTasks;
  },
});

export type TaskTemplateOccurrence = {
  // The id the generated Task will get.
  id: string;
  template: TaskTemplate;
  date: string;
  time: string | null;
};

// Occurrences in [fromDate, toDate] that generation has not created yet, i.e.
// Tasks that will appear later. Mirrors generateTasksForTemplateIds: only
// occurrences from the lastGeneratedAt checkpoint on are candidates.
export const taskTemplateUpcomingOccurrences = selector({
  name: "taskTemplateUpcomingOccurrences",
  args: {
    fromDate: v.number(),
    toDate: v.number(),
  },
  handler: function* taskTemplateUpcomingOccurrences({ fromDate, toDate }) {
    const templates = yield* allTaskTemplates({});
    const candidates: TaskTemplateOccurrence[] = [];

    for (const template of templates) {
      const policy = buildRecurrencePolicy(template);
      const r = createRuleWithDtstart(template.repeatRule, policy.dtstart);
      const range = policy.canonicalizeRange(
        new Date(fromDate),
        new Date(toDate),
      );
      const checkpoint = policy.canonicalizeGenerationRange(
        new Date(template.lastGeneratedAt),
        new Date(toDate),
      ).from;
      const from = range.from > checkpoint ? range.from : checkpoint;
      if (from > range.to) continue;

      const time = isDailyOrCoarser(template.repeatRule) ? template.time : null;
      for (const epoch of occurrenceEpochs(r, { from, to: range.to }, policy)) {
        candidates.push({
          id: yield* genTaskId({ taskTemplateId: template.id, epoch }),
          template,
          date: occurrenceDMY(template, epoch),
          time: time ?? null,
        });
      }
    }

    if (candidates.length === 0) return candidates;
    const existing = yield* selectFrom(tasksTable, "byId").where((q) =>
      candidates.map((c) => q.eq("id", c.id)),
    );
    const existingIds = new Set(existing.map((task) => task.id));
    return candidates.filter((c) => !existingIds.has(c.id));
  },
});

export const newTasksToGenForTaskTemplate = selector({
  name: "newTasksToGenForTaskTemplate",
  args: {
    templateId: v.string(),
    toDate: v.number(),
  },
  handler: function* newTasksToGenForTaskTemplate({ templateId, toDate }) {
    const template = yield* taskTemplateById({ id: templateId });
    if (!template) return [];
    const to = new Date(toDate);

    const policy = buildRecurrencePolicy(template);
    const r = createRuleWithDtstart(template.repeatRule, policy.dtstart);
    const newTasks: Task[] = [];

    // Cap generation window to 2 weeks to avoid generating thousands of tasks
    const earliestFrom = Math.max(
      template.lastGeneratedAt,
      toDate - MAX_GENERATION_WINDOW_MS,
    );

    const range = policy.canonicalizeGenerationRange(
      new Date(earliestFrom),
      to,
    );
    for (const epoch of occurrenceEpochs(r, range, policy)) {
      const taskId = yield* genTaskId({
        taskTemplateId: template.id,
        epoch,
      });
      const existingTask = yield* taskById({ id: taskId });
      if (!existingTask) {
        newTasks.push(
          yield* templateToTask({
            tmpl: template,
            epoch,
          }),
        );
      }
    }

    return newTasks;
  },
});

export const newTasksToGenForTaskTemplates = selector({
  name: "newTasksToGenForTaskTemplates",
  args: { toDate: v.number() },
  handler: function* newTasksToGenForTaskTemplates({ toDate }) {
    const templateIds = yield* taskTemplateIds({});
    const newTasks: Task[] = [];

    for (const templateId of templateIds) {
      const tasks = yield* newTasksToGenForTaskTemplate({
        templateId,
        toDate,
      });
      newTasks.push(...tasks);
    }

    return newTasks;
  },
});

export const taskTemplateCanDrop = selector({
  name: "taskTemplateCanDrop",
  args: {
    taskTemplateId: v.string(),
    dropId: v.string(),
    dropModelType: possibleModelType,
  },
  handler: function* taskTemplateCanDrop({
    taskTemplateId,
    dropId,
    dropModelType,
  }) {
    // App drops unwrap stash entries before calling the item handler.
    if (dropModelType === "stashEntry") return false;

    return yield* appCanDrop({
      id: taskTemplateId,
      modelType: taskTemplateType,
      dropId,
      dropModelType,
    });
  },
});

// Actions
export const createTaskTemplate = action({
  name: "createTaskTemplate",
  args: {
    now: v.number(),
    template: v.required(v.partial(taskTemplatesTable.v()), [
      "orderToken",
      "projectSectionId",
    ]),
  },
  handler: function* createTaskTemplate({ now, template }) {
    const id = template.id || uuidv7();
    assertValidTaskTime(template.time);
    assertValidTaskDuration(template.durationMinutes);

    const newTemplate: TaskTemplate = yield* withAutoCoverAttachment({
      type: taskTemplateType,
      id,
      title: "New template",
      repeatRule: defaultRule,
      repeatRuleDtStart: now,
      createdAt: now,
      lastGeneratedAt: now,
      ...(yield* createdByField()),
      ...template,
    });

    yield* insert(taskTemplatesTable, [newTemplate]);
    yield* ensureInlineAttachmentLinks(taskTemplateType, id, newTemplate);
    return newTemplate;
  },
});

export const updateTemplate = action({
  name: "updateTemplate",
  args: {
    id: v.string(),
    template: v.partial(taskTemplatesTable.v()),
  },
  handler: function* updateTemplate({ id, template }) {
    const templateInState = yield* taskTemplateById({ id });
    if (!templateInState) throw new Error("Template not found");
    assertValidTaskTime(template.time);
    assertValidTaskDuration(template.durationMinutes);

    const updatedTemplate = yield* withAutoCoverAttachment(
      syncItemRichText(templateInState, {
        ...templateInState,
        ...template,
      }),
      templateInState,
    );
    yield* upsert(taskTemplatesTable, [updatedTemplate]);
    yield* ensureInlineAttachmentLinks(
      taskTemplateType,
      id,
      updatedTemplate,
      templateInState,
    );
    return updatedTemplate;
  },
});

export const deleteTemplates = action({
  name: "deleteTemplates",
  args: { taskTemplateIds: v.array(v.string()) },
  handler: function* deleteTemplates({ taskTemplateIds }) {
    const taskIds = yield* taskIdsOfTemplateId({ ids: taskTemplateIds });
    for (const tId of taskIds) {
      yield* updateTask({
        id: tId,
        task: {
          templateId: null,
          templateDate: null,
        },
      });
    }
    yield* deleteForParents({
      parentIds: taskTemplateIds,
      parentType: taskTemplateType,
    });
    yield* deleteRows(taskTemplatesTable, taskTemplateIds);
    yield* deleteItemAttachmentLinks(taskTemplateType, taskTemplateIds);
    yield* deleteItemComments(taskTemplateType, taskTemplateIds);
  },
});

export const createTaskTemplateFromTask = action({
  name: "createTaskTemplateFromTask",
  args: {
    task: tasksTable.v(),
    data: v.partial(taskTemplatesTable.v()),
    now: v.number(),
    id: v.optional(v.string()),
  },
  handler: function* createTaskTemplateFromTask({
    task,
    data,
    now,
    id: newId = uuidv7(),
  }) {
    if (newId === task.id) throw new Error("Conversion needs a new ID");
    // Read before deleteTasks removes the task's DailyEntry.
    const entryTime = (yield* dailyEntryByTaskId({ taskId: task.id }))?.time;
    yield* copyItems({
      fromParentId: task.id,
      fromParentType: taskType,
      toParentId: newId,
      toParentType: taskTemplateType,
    });
    yield* moveItemAttachments(
      { parentType: taskType, parentId: task.id },
      { parentType: taskTemplateType, parentId: newId },
    );
    yield* moveItemComments(
      { parentType: taskType, parentId: task.id },
      { parentType: taskTemplateType, parentId: newId },
    );
    yield* deleteTasks({ ids: [task.id] });

    const template: TaskTemplate = {
      type: taskTemplateType,
      title: task.title,
      ...(task.content === undefined ? {} : { content: task.content }),
      orderToken: task.orderToken,
      createdAt: task.createdAt,
      ...keepCreatedBy(task),
      ...keepSensitive(task),
      repeatRule: defaultRule,
      repeatRuleDtStart: now,
      lastGeneratedAt: now,
      projectSectionId: task.projectSectionId,
      ...(entryTime == null ? {} : { time: entryTime }),
      ...(task.durationMinutes == null
        ? {}
        : { durationMinutes: task.durationMinutes }),
      ...(task.coverAttachmentId === undefined
        ? {}
        : { coverAttachmentId: task.coverAttachmentId }),
      ...data,
      id: newId,
    };
    assertValidTaskTime(template.time);
    assertValidTaskDuration(template.durationMinutes);

    yield* insert(taskTemplatesTable, [template]);
    yield* generateTasksForTemplateIds({
      templateIds: [template.id],
      toDate: now,
    });
    return template;
  },
});

export const taskTemplateHandleDrop = action({
  name: "taskTemplateHandleDrop",
  args: {
    taskTemplateId: v.string(),
    dropId: v.string(),
    dropModelType: possibleModelType,
    edge: v.union(v.literal("top"), v.literal("bottom")),
  },
  handler: function* taskTemplateHandleDrop({
    taskTemplateId,
    dropId,
    dropModelType,
    edge,
  }) {
    if (
      !(yield* taskTemplateCanDrop({
        taskTemplateId,
        dropId,
        dropModelType,
      }))
    )
      return;

    const template = yield* taskTemplateById({ id: taskTemplateId });
    if (!template) return;

    const dropItem = yield* appById({
      id: dropId,
      modelType: dropModelType,
    });
    if (!dropItem) return;

    const orderToken = generateKeyPositionedBetween(
      template,
      yield* projectSectionItemSiblings({ itemId: taskTemplateId }),
      edge === "top" ? "before" : "after",
    );

    if (isTask(dropItem)) {
      yield* updateTask({
        id: dropItem.id,
        task: {
          projectSectionId: template.projectSectionId,
          orderToken,
        },
      });
    } else if (isTaskTemplate(dropItem)) {
      yield* updateTemplate({
        id: dropItem.id,
        template: {
          projectSectionId: template.projectSectionId,
          orderToken,
        },
      });
    } else if (isNote(dropItem)) {
      yield* updateNote({
        id: dropItem.id,
        note: {
          projectSectionId: template.projectSectionId,
          orderToken,
        },
      });
    } else if (isDailyEntry(dropItem)) {
      const droppedTask = yield* taskById({ id: dropItem.taskId });
      if (droppedTask) {
        yield* updateTask({
          id: droppedTask.id,
          task: {
            projectSectionId: template.projectSectionId,
            orderToken,
          },
        });
      }
    } else if (
      yield* checklistItemCanDropOnParent({
        parentId: taskTemplateId,
        parentType: taskTemplateType,
        dropId,
        dropModelType,
      })
    ) {
      yield* checklistItemHandleDropOnParent({
        parentId: taskTemplateId,
        parentType: taskTemplateType,
        dropId,
        dropModelType,
        edge,
      });
    }
  },
});

function* generateTasksForTemplateIds({
  templateIds,
  toDate,
}: {
  templateIds: string[];
  toDate: number;
}) {
  let generatedCount = 0;

  for (const templateId of templateIds) {
    const template = yield* taskTemplateById({ id: templateId });
    if (!template) continue;
    const newTasks = yield* newTasksToGenForTaskTemplate({
      templateId,
      toDate,
    });
    // Sub-daily rules carry their own time in each occurrence.
    const time = isDailyOrCoarser(template.repeatRule) ? template.time : null;

    for (const task of newTasks) {
      if (task.templateId === null) {
        throw new Error("TemplateId is null");
      }

      yield* copyItemAttachments(
        { parentType: taskTemplateType, parentId: task.templateId },
        { parentType: taskType, parentId: task.id },
      );
      yield* createTaskAfterSectionItem({
        itemId: task.templateId,
        taskParams: { ...task },
      });
      yield* copyItems({
        fromParentId: task.templateId,
        fromParentType: taskTemplateType,
        toParentId: task.id,
        toParentType: taskType,
      });
      yield* createEntryInDailyList({
        taskId: task.id,
        date: occurrenceDMY(template, task.createdAt),
        time,
      });
      generatedCount += 1;
    }

    // lastGeneratedAt is a generation checkpoint, not the last occurrence. It
    // syncs to every device, so it moves only when tasks are generated;
    // MAX_GENERATION_WINDOW_MS bounds the scan of an idle template.
    if (newTasks.length > 0) {
      yield* updateTemplate({
        id: templateId,
        template: { lastGeneratedAt: toDate },
      });
    }
  }

  return generatedCount;
}

export const generateTasksFromTemplates = action({
  name: "generateTasksFromTemplates",
  args: { toDate: v.number() },
  handler: function* generateTasksFromTemplates({ toDate }) {
    const templateIds = yield* taskTemplateIds({});
    return yield* generateTasksForTemplateIds({ templateIds, toDate });
  },
});

export const generateTasksForTemplate = action({
  name: "generateTasksForTemplate",
  args: { templateId: v.string(), toDate: v.number() },
  handler: function* generateTasksForTemplate({ templateId, toDate }) {
    return yield* generateTasksForTemplateIds({
      templateIds: [templateId],
      toDate,
    });
  },
});

export const cleanAllTaskTemplates = action({
  name: "cleanAllTaskTemplates",
  args: {},
  handler: function* cleanAllTaskTemplates() {
    const templates = yield* allTaskTemplates({});
    for (const template of templates) {
      yield* deleteRows(taskTemplatesTable, [template.id]);
    }
  },
});

export const moveTemplateToProject = action({
  name: "moveTemplateToProject",
  args: {
    templateId: v.string(),
    projectId: v.string(),
  },
  handler: function* moveTemplateToProject({ templateId, projectId }) {
    const template = yield* taskTemplateById({ id: templateId });
    if (!template) throw new Error("Template not found");

    const firstSection = yield* firstProjectSectionChild({ projectId });
    if (!firstSection) throw new Error("No sections found");

    yield* updateTemplate({
      id: templateId,
      template: {
        projectSectionId: firstSection.id,
      },
    });
  },
});

// Local slice object for registerModelSlice (not exported)
const taskTemplatesSlice = {
  byId: taskTemplateById,
  delete: deleteTemplates,
  canDrop: taskTemplateCanDrop,
  handleDrop: taskTemplateHandleDrop,
};

registerModelSlice(taskTemplatesSlice, taskTemplatesTable, taskTemplateType);
