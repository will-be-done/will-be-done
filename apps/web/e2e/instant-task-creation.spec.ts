import type {
  HyperDBTraceInspector,
  TraceSummary,
} from "@will-be-done/hyperdb/tracing";
import { format } from "date-fns";
import { expect, test, type Locator, type Page } from "playwright/test";

import {
  createSpace,
  dailyTaskItem,
  openSpace,
  projectTaskItem,
  projectSidebarLink,
  signupUser,
  uniqueE2EName,
  waitForSyncedText,
} from "./helpers";

// Creating a task must finish in memory, in the same frame: no storage read,
// no wait for another transaction's lock, no async commit. HyperDB records this
// on each trace (`sync`, `inMem`), read here through globalThis.__hyperdbTraces.

type TracesGlobal = { __hyperdbTraces: HyperDBTraceInspector };

const watchedActions = [
  "createTaskInList",
  "createTaskInSection",
  "createTaskNextToListItem",
  "appDeleteModel",
  "convertTaskToNote",
];

async function expectInstant(
  page: Page,
  action: string,
  run: () => Promise<void>,
) {
  await page.evaluate(() =>
    (globalThis as unknown as TracesGlobal).__hyperdbTraces.clear(),
  );
  await run();

  const { created, storageWork } = await page.evaluate((names) => {
    const traces = (
      globalThis as unknown as TracesGlobal
    ).__hyperdbTraces.traces({ db: "space", limit: 10_000, dir: "asc" });
    return {
      created: traces.filter(
        (trace) => trace.kind === "action" && names.includes(trace.name),
      ),
      storageWork: traces.filter((trace) => !trace.sync || !trace.inMem),
    };
  }, watchedActions);

  expect(created.map((trace) => trace.name)).toEqual([action]);
  // A `begin` wait means another transaction held the lock; the message lists
  // what touched storage meanwhile, which is usually that transaction.
  expect(
    instantFields(created[0]!),
    `${action} was not instant. Storage work during this step:\n${storageWork
      .map(
        (trace) =>
          `${trace.kind} ${trace.name} ${trace.durationMs ?? "?"}ms ${JSON.stringify(
            trace.awaited ?? {},
          )} ${JSON.stringify(trace.persistSelects)}`,
      )
      .join("\n")}`,
  ).toEqual({ status: "success", sync: true, inMem: true });
}

const instantFields = (trace: TraceSummary) => ({
  status: trace.status,
  sync: trace.sync,
  inMem: trace.inMem,
  ...(trace.awaited ? { awaited: trace.awaited } : {}),
  ...(trace.persistSelects.length > 0
    ? { persistSelects: trace.persistSelects }
    : {}),
});

type ItemOf = (page: Page, title: string) => Locator;

const exactly =
  (itemOf: ItemOf): ItemOf =>
  (page, title) =>
    itemOf(page, title).and(page.locator(`[data-copy-text="${title}"]`));
const dailyItem = exactly(dailyTaskItem);
const projectItem = exactly(projectTaskItem);

async function addTask(
  page: Page,
  {
    action,
    add,
    itemOf,
    title,
  }: {
    action: string;
    add: Locator;
    itemOf: ItemOf;
    title: string;
  },
) {
  await expectInstant(page, action, async () => {
    await add.click();
    await page.getByLabel("Edit task title").fill(title);
    await page.keyboard.press("Escape");
    await expect(itemOf(page, title)).toBeVisible();
  });
}

async function addSiblings(page: Page, itemOf: ItemOf, title: string) {
  for (const [key, sibling] of [
    ["o", `${title} below`],
    ["Shift+O", `${title} above`],
  ] as const) {
    await itemOf(page, title).focus();
    await expectInstant(page, "createTaskNextToListItem", async () => {
      await page.keyboard.press(key);
      await page.getByLabel("Edit task title").fill(sibling);
      await page.keyboard.press("Escape");
      await expect(itemOf(page, sibling)).toBeVisible();
    });
  }
}

test.beforeEach(async ({ page }) => {
  const spaceName = uniqueE2EName("Instant Space");
  await signupUser(page);
  await createSpace(page, spaceName);
  await openSpace(page, spaceName);
});

test("creates tasks instantly on the day page", async ({ page }) => {
  const add = page.getByRole("button", { name: "Add task" });

  for (const title of ["Day first", "Day second"]) {
    await addTask(page, {
      action: "createTaskInList",
      add,
      itemOf: dailyItem,
      title,
    });
  }
  await addSiblings(page, dailyItem, "Day first");
});

test("creates tasks instantly on the timeline", async ({ page }) => {
  await page.getByRole("link", { name: "timeline", exact: true }).click();
  const today = page
    .locator('#timeline-days [data-column-model-type="dailyList"]')
    .filter({
      has: page.getByRole("button", {
        name: new RegExp(`^${format(new Date(), "dd MMM")}`),
      }),
    });
  await expect(today).toBeVisible();

  for (const title of ["Timeline first", "Timeline second"]) {
    await addTask(page, {
      action: "createTaskInList",
      add: today.getByRole("button", { name: "Add task" }),
      itemOf: dailyItem,
      title,
    });
  }
  await addSiblings(page, dailyItem, "Timeline first");
});

test("creates tasks instantly in a project", async ({ page }) => {
  await projectSidebarLink(page, "Inbox").click();
  await expect(page).toHaveURL(/\/projects\//);
  // The day page stays mounted until the project route is ready, and it has
  // its own "Add task".
  await expect(
    page.getByRole("heading", { name: "Inbox", level: 1 }),
  ).toBeVisible();
  const add = page.getByRole("button", { name: "Add task" });
  await expect(add).toHaveCount(1);

  for (const title of ["Project first", "Project second"]) {
    await addTask(page, {
      action: "createTaskInSection",
      add,
      itemOf: projectItem,
      title,
    });
  }
  await addSiblings(page, projectItem, "Project first");
});

test("deletes a task instantly", async ({ page }) => {
  await projectSidebarLink(page, "Inbox").click();
  await expect(
    page.getByRole("heading", { name: "Inbox", level: 1 }),
  ).toBeVisible();
  const add = page.getByRole("button", { name: "Add task" });
  await expect(add).toHaveCount(1);
  for (const title of ["Delete me", "Keep me"]) {
    await addTask(page, {
      action: "createTaskInSection",
      add,
      itemOf: projectItem,
      title,
    });
  }

  await projectItem(page, "Delete me").focus();
  await expectInstant(page, "appDeleteModel", async () => {
    await page.keyboard.press("Backspace");
    await expect(projectItem(page, "Delete me")).toHaveCount(0);
  });
});

test("converts a task to a note instantly", async ({ page }) => {
  await projectSidebarLink(page, "Inbox").click();
  await expect(
    page.getByRole("heading", { name: "Inbox", level: 1 }),
  ).toBeVisible();
  const add = page.getByRole("button", { name: "Add task" });
  await expect(add).toHaveCount(1);
  // The tasks must be stored before the reload below.
  const stored = waitForSyncedText(page, "Focus me");
  for (const title of ["Make me a note", "Focus me"]) {
    await addTask(page, {
      action: "createTaskInSection",
      add,
      itemOf: projectItem,
      title,
    });
  }
  await stored;
  // A fresh page has not read the comments of the task to convert, as when
  // the details panel shows another item.
  await page.reload();
  await expect(projectItem(page, "Focus me")).toBeVisible();
  await projectItem(page, "Focus me").focus();

  const task = projectItem(page, "Make me a note");
  await task.hover();
  await task.getByRole("button", { name: "Task actions" }).click();
  await expectInstant(page, "convertTaskToNote", async () => {
    await page.getByRole("menuitem", { name: "Convert to note" }).click();
    await expect(
      page
        .locator('[data-focusable-key^="note^^"]')
        .filter({ hasText: "Make me a note" }),
    ).toBeVisible();
  });
});
