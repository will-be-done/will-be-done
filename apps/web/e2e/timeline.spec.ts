import {
  addDays,
  differenceInCalendarDays,
  differenceInCalendarMonths,
  format,
  parse,
  startOfWeek,
} from "date-fns";
import { expect, test, type Locator, type Page } from "playwright/test";

import { COLUMN_WIDTH } from "../src/components/TasksGrid/columnWidth.ts";
import {
  createProject,
  createProjectTask,
  createSpace,
  openSpace,
  projectSidebarLink,
  projectTaskItem,
  signupUser,
  stashPanel,
  dailyTaskItem,
  uniqueE2EName,
  waitForSyncedText,
} from "./helpers";

const monday = startOfWeek(new Date(), { weekStartsOn: 1 });

test("opens on this week's Monday and fills the screen with days", async ({
  page,
}) => {
  await openTimeline(page);

  await expectFirstDay(page, monday);
  await expect(dayColumn(page, addDays(monday, 2))).toBeInViewport({
    ratio: 1,
  });
  await expect.poll(() => daysPastRightEdge(page)).toBeGreaterThan(0);

  await page.setViewportSize({ width: 2200, height: 720 });
  await expect.poll(() => daysPastRightEdge(page)).toBeGreaterThan(0);
  await expectFirstDay(page, monday);

  // Any date opens with that day first.
  const wednesday = addDays(monday, 2);
  await openTimelineAt(page, wednesday);
  await expectFirstDay(page, wednesday);
});

test("scrolls without end both ways and renders only the days near the screen", async ({
  page,
}) => {
  await openTimeline(page);

  await scrollByDays(page, 60);
  await expectFirstDay(page, addDays(monday, 60));
  await expect.poll(() => renderedDayCount(page)).toBeLessThan(60);

  await scrollByDays(page, -120);
  await expectFirstDay(page, addDays(monday, -60));
  await expect.poll(() => renderedDayCount(page)).toBeLessThan(60);
});

test("steps day by day, including quick clicks and a partly scrolled day", async ({
  page,
}) => {
  await openTimeline(page);
  const next = page.getByRole("button", { name: "Next day" });
  const previous = page.getByRole("button", { name: "Previous day" });

  for (let i = 0; i < 3; i++) await next.click();
  await expectFirstDay(page, addDays(monday, 3));

  // Past the days rendered on the left.
  for (let i = 0; i < 15; i++) await previous.click();
  await expectFirstDay(page, addDays(monday, -12));

  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expectFirstDay(page, monday);

  // A cut first day is revealed before stepping back past it.
  const tuesdayWidth = await dayWidth(page, addDays(monday, 1));
  await scrollByPixels(page, (await dayWidth(page, monday)) + tuesdayWidth / 2);
  await expect(navDate(page)).toHaveText(label(addDays(monday, 1)));
  await previous.click();
  await expectFirstDay(page, addDays(monday, 1));

  await scrollByPixels(page, tuesdayWidth / 2);
  await next.click();
  await expectFirstDay(page, addDays(monday, 2));
});

test("jumps to picked dates near and far, and back to this week", async ({
  page,
}) => {
  await openTimeline(page);

  const nearby = addDays(monday, 9);
  await pickDate(page, monday, nearby);
  await expectFirstDay(page, nearby);

  const farAway = new Date(monday.getFullYear(), monday.getMonth() + 3, 15);
  await pickDate(page, nearby, farAway);
  await expectFirstDay(page, farAway);

  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expectFirstDay(page, monday);
});

test("adds tasks to far days, which load again after scrolling away", async ({
  page,
}) => {
  await openTimeline(page);
  const title = uniqueE2EName("E2E far timeline task");
  const farAway = new Date(monday.getFullYear(), monday.getMonth() + 2, 10);

  await pickDate(page, monday, farAway);
  await expectFirstDay(page, farAway);
  const synced = waitForSyncedText(page, title);
  await addTaskByEmptyDay(page, farAway, title);
  await expect(dayColumn(page, farAway)).toContainText(title);

  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expectFirstDay(page, monday);
  await expect(dailyTaskItem(page, title)).toHaveCount(0);

  await synced;
  await page.reload();
  await expectFirstDay(page, monday);
  await pickDate(page, monday, farAway);
  await expect(dayColumn(page, farAway)).toContainText(title);
});

test("outlines project tasks only while their day is on the screen", async ({
  page,
}) => {
  const projectTitle = uniqueE2EName("E2E Outline Project");
  const todayTask = uniqueE2EName("E2E task on Monday");
  const laterTask = uniqueE2EName("E2E task in ten days");
  await openTimeline(page, { projectTitle });
  // Far enough to be off screen even with the days between folded.
  const later = addDays(monday, 30);

  await addTaskByEmptyDay(page, monday, todayTask);
  await expect(projectTaskItem(page, todayTask)).toHaveClass(/outline-dashed/);

  await scrollByDays(page, 30);
  await expectFirstDay(page, later);
  await addTaskByEmptyDay(page, later, laterTask);
  await expect(projectTaskItem(page, laterTask)).toHaveClass(/outline-dashed/);
  await expect(projectTaskItem(page, todayTask)).not.toHaveClass(
    /outline-dashed/,
  );

  // Picking another project keeps the timeline where it is.
  await projectSidebarLink(page, projectTitle).click();
  await expect(page).toHaveURL(/projectId=/);
  await expectFirstDay(page, later);
  await page.getByRole("link", { name: /^Inbox(?:\s+\d+)?$/ }).click();

  // A day past the screen edge is not outlined.
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expectFirstDay(page, monday);
  await expect(projectTaskItem(page, todayTask)).toHaveClass(/outline-dashed/);
  await expect(projectTaskItem(page, laterTask)).not.toHaveClass(
    /outline-dashed/,
  );
});

test("scrolls while a dragged task is held at either edge", async ({
  page,
}) => {
  await openTimeline(page);
  const title = uniqueE2EName("E2E dragged timeline task");
  const source = await createProjectTask(page, title);
  const box = (await timeline(page).boundingBox())!;
  const atX = (x: number) => ({ clientX: x, clientY: box.y + box.height / 2 });

  await expect(source).toHaveAttribute("draggable", "true");
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await source.dispatchEvent("dragstart", { dataTransfer });

  await timeline(page).dispatchEvent("dragover", {
    dataTransfer,
    ...atX(box.x + box.width - 5),
  });
  await expect.poll(() => firstDayOffset(page)).toBeGreaterThan(6);

  // Past the stash's tab, which takes drops itself.
  await timeline(page).dispatchEvent("dragover", {
    dataTransfer,
    ...atX(box.x + (await timelineInset(page)) + 5),
  });
  await expect.poll(() => firstDayOffset(page)).toBeLessThan(4);

  // Hovering a day stops the scroll; dropping schedules the task there.
  const target = addDays(monday, (await firstDayOffset(page)) + 1);
  const column = dayColumn(page, target);
  const columnBox = (await column.boundingBox())!;
  await column.dispatchEvent("dragover", {
    dataTransfer,
    ...atX(columnBox.x + columnBox.width / 2),
  });
  await column.dispatchEvent("drop", { dataTransfer });
  await dataTransfer.dispose();

  await expect(column).toContainText(title);
  await expect(projectTaskItem(page, title)).toHaveClass(/outline-dashed/);
});

test("scrolls with a minimap of mostly past days", async ({ page }) => {
  await openTimeline(page);
  const thumb = page.getByTestId("timeline-scrollbar-thumb");
  const away = 14;
  const target = addDays(monday, away);

  // The day ticks always show; the thumb shows on hover, like the app's
  // other scrollbars, and starts at the first day on screen.
  await expect(minimapTick(page, monday)).toBeVisible();
  await expect(thumb).toHaveCSS("opacity", "0");
  await timeline(page).hover();
  await expect(thumb).toHaveCSS("opacity", "1");
  const rest = (await thumb.boundingBox())!;
  const mondayTick = (await minimapTick(page, monday).boundingBox())!;
  const dayPx =
    (await minimapTick(page, addDays(monday, 1)).boundingBox())!.x -
    mondayTick.x;
  expect(
    Math.abs(rest.x - (mondayTick.x - (dayPx - mondayTick.width) / 2)),
  ).toBeLessThan(2);

  // The native scrollbar is hidden.
  expect(
    await timeline(page).evaluate(
      (el: HTMLElement) => el.offsetHeight - el.clientHeight,
    ),
  ).toBe(0);

  // Dragging the thumb onto a day scrolls there, and it stays.
  const grab = { x: rest.x + rest.width / 2, y: rest.y + rest.height / 2 };
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + away * dayPx, grab.y, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => Math.abs((await firstDayOffset(page)) - away))
    .toBeLessThanOrEqual(1);
  const dropped = (await thumb.boundingBox())!.x;
  expect(Math.abs(dropped - (rest.x + away * dayPx))).toBeLessThan(dayPx * 2);

  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expectFirstDay(page, monday);

  // Clicking a tick jumps to its day.
  const targetTick = (await minimapTick(page, target).boundingBox())!;
  await page.mouse.click(targetTick.x + targetTick.width / 2, grab.y);
  await expectFirstDay(page, target);

  // The press that jumps keeps hold of the thumb and drags on.
  const before = addDays(target, -10);
  const beforeTick = (await minimapTick(page, before).boundingBox())!;
  await page.mouse.move(beforeTick.x + beforeTick.width / 2, grab.y);
  await page.mouse.down();
  await page.mouse.move(
    beforeTick.x + beforeTick.width / 2 + 5 * dayPx,
    grab.y,
    {
      steps: 5,
    },
  );
  await page.mouse.up();
  await expect
    .poll(async () => Math.abs((await firstDayOffset(page)) - (away - 5)))
    .toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expectFirstDay(page, monday);
  await page.mouse.click(targetTick.x + targetTick.width / 2, grab.y);
  await expectFirstDay(page, target);

  // The wheel over the bar still reaches the days under it.
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.wheel(await dayWidth(page, target), 0);
  await expectFirstDay(page, addDays(target, 1));

  // Held past the track's edge, the thumb keeps scrolling beyond it and
  // waits at the edge. The track fits days 3px apart.
  expect(dayPx).toBe(5);
  const track = (await page.getByTestId("timeline-minimap").boundingBox())!;
  const atTarget = (await thumb.boundingBox())!;
  const grabTarget = { x: atTarget.x + atTarget.width / 2, y: grab.y };
  await page.mouse.move(grabTarget.x, grabTarget.y);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width + 60, grab.y, { steps: 8 });
  const lastTick = page.getByTestId("timeline-minimap-tick").last();
  const trackEnd = differenceInCalendarDays(
    parse((await lastTick.getAttribute("data-date"))!, "yyyy-MM-dd", monday),
    monday,
  );
  await expect.poll(() => firstDayOffset(page)).toBeGreaterThan(trackEnd);
  const lastBox = (await lastTick.boundingBox())!;
  const railEnd = lastBox.x + dayPx - 1;
  await page.mouse.up();
  const pinned = (await thumb.boundingBox())!;
  expect(Math.abs(pinned.x + pinned.width - railEnd)).toBeLessThan(1);

  // A picked day far away leaves the track around today.
  const farAway = new Date(monday.getFullYear() + 1, 8, 15);
  await pickDate(
    page,
    parse(await navDate(page).innerText(), "dd MMM yyyy", monday),
    farAway,
  );
  await expectFirstDay(page, farAway);
  await expect(minimapTick(page, monday)).toBeVisible();
  const farPinned = (await thumb.boundingBox())!;
  expect(Math.abs(farPinned.x + farPinned.width - railEnd)).toBeLessThan(1);
});

test("shows a day's planned and done tasks on its minimap tick", async ({
  page,
}) => {
  await openTimeline(page);
  const tuesday = addDays(monday, 1);
  await addTaskByEmptyDay(page, tuesday, uniqueE2EName("E2E minimap task"));

  await timeline(page).hover();
  const box = (await minimapTick(page, tuesday).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const card = page.getByTestId("timeline-minimap-card");
  await expect(card).toContainText(format(tuesday, "EEE, d MMM yyyy"));
  await expect(card).toContainText("1 planned · 0 done");

  const next = (await minimapTick(page, addDays(tuesday, 1)).boundingBox())!;
  await page.mouse.move(next.x + next.width / 2, box.y + box.height / 2);
  await expect(card).toContainText("Nothing planned");
});

test("keeps the first day on screen in the URL", async ({ page }) => {
  await openTimeline(page);
  const scrolled = addDays(monday, 5);
  await scrollByDays(page, 5);
  await expectFirstDay(page, scrolled);
  await expect(page).toHaveURL(new RegExp(`[?&]day=${ymd(scrolled)}`));

  // Reloading, or opening a shared link, shows the same days.
  await page.reload();
  await expectFirstDay(page, scrolled);

  // A picked date is a step that Back undoes.
  const farAway = new Date(monday.getFullYear(), monday.getMonth() + 2, 10);
  await pickDate(page, scrolled, farAway);
  await expectFirstDay(page, farAway);
  await expect(page).toHaveURL(new RegExp(`[?&]day=${ymd(farAway)}`));
  await page.goBack();
  await expectFirstDay(page, scrolled);
  await page.goForward();
  await expectFirstDay(page, farAway);

  await page.getByRole("link", { name: "timeline", exact: true }).click();
  await expectFirstDay(page, monday);
});

test("keeps the first day in place when days around it change width", async ({
  page,
}) => {
  await openTimeline(page);
  const header = (date: Date) =>
    dayColumn(page, date).getByRole("button", {
      name: new RegExp(`^${format(date, "dd MMM")}`),
    });
  // A task keeps Monday open whatever today is.
  await addTaskByEmptyDay(page, monday, uniqueE2EName("E2E Monday task"));
  const open = await dayWidth(page, monday);

  // The open day leaves the rendered days and comes back in place of a slot
  // as wide as it, so the scroll is never written, which would stop iOS
  // momentum.
  await countScrollWrites(page);
  await scrollByDays(page, 30);
  await scrollByDays(page, -30);
  await expectFirstDay(page, monday);
  expect(await scrollWrites(page)).toBe(0);

  await header(monday).click();
  await expect.poll(() => dayWidth(page, monday)).toBeLessThan(open / 2);

  const folded = await dayWidth(page, monday);
  await expect.poll(() => dayLeft(page, addDays(monday, 1))).toBe(folded);

  // Coming back from far right renders the folded day narrower than guessed.
  await scrollByDays(page, 30);
  await expect(navDate(page)).toHaveText(label(addDays(monday, 30)));
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expectFirstDay(page, monday);
  await expect.poll(() => dayLeft(page, addDays(monday, 1))).toBe(folded);

  // Scrolling back over the folded day from its right.
  const tuesday = await dayWidth(page, addDays(monday, 1));
  await scrollByPixels(page, folded + tuesday);
  await expectFirstDay(page, addDays(monday, 2));
  await scrollByPixels(page, -tuesday - folded);
  await expectFirstDay(page, monday);

  await header(monday).click();
  await expect.poll(() => dayLeft(page, addDays(monday, 1))).toBe(open);
  await expectFirstDay(page, monday);
});

test("moves focus and tasks by keyboard across days past the screen edge", async ({
  page,
}) => {
  await openTimeline(page);
  const placeholder = (date: Date) =>
    dayColumn(page, date).locator("[data-focus-placeholder]");

  // Past the days rendered at first, there and back. Each key waits for its
  // day to load, which a held key's repeats leave time for.
  const press = async (key: string, date: Date) => {
    await expect(placeholder(date)).toBeAttached();
    await page.keyboard.press(key);
    await expect(placeholder(date)).toBeFocused();
  };
  await placeholder(monday).focus();
  for (let i = 1; i <= 20; i++) await press("KeyL", addDays(monday, i));
  await expect(dayColumn(page, addDays(monday, 20))).toBeInViewport({
    ratio: 1,
  });

  for (let i = 19; i >= -5; i--) await press("KeyH", addDays(monday, i));
  // A day comes in whole, header and all, at the edge it enters from.
  await expectFirstDay(page, addDays(monday, -5));

  // With the stash closed, a task on the first day moves to the day before.
  const title = uniqueE2EName("E2E task moved by keyboard");
  await page.keyboard.press("KeyI");
  await page.getByLabel("Edit task title").fill(title);
  await page.keyboard.press("Escape");
  await expect(dayColumn(page, addDays(monday, -5))).toContainText(title);
  await dailyTaskItem(page, title).click();
  await page.keyboard.press("Control+KeyH");
  await expect(dayColumn(page, addDays(monday, -6))).toContainText(title);
  await expectFirstDay(page, addDays(monday, -6));
  await page.keyboard.press("Control+KeyL");
  await expect(dayColumn(page, addDays(monday, -5))).toContainText(title);
});

test("keeps a task focused while the open stash covers its day", async ({
  page,
}) => {
  await openTimeline(page);
  const title = uniqueE2EName("E2E task behind the stash");
  await addTaskByEmptyDay(page, monday, title);
  const task = dailyTaskItem(page, title);
  await task.click();
  await page.keyboard.press("Backslash");
  await expect(stashPanel(page)).toHaveAttribute("aria-hidden", "false");

  await scrollByDays(page, 1);
  await expectFirstDay(page, addDays(monday, 1));
  await expect(task).toBeFocused();

  const tuesday = dayColumn(page, addDays(monday, 1)).locator(
    "[data-focus-placeholder]",
  );
  await page.keyboard.press("KeyL");
  await expect(tuesday).toBeFocused();
  // The covered day is passed over on the way back.
  await page.keyboard.press("KeyH");
  await expect(
    stashPanel(page).locator("[data-focus-placeholder]"),
  ).toBeFocused();
});

test("follows the scroll again after the days were squeezed to no width", async ({
  page,
}) => {
  await openTimeline(page);
  // The widest stash leaves a narrow window no room for days.
  await page.evaluate(() =>
    localStorage.setItem(
      "stash-size",
      JSON.stringify({ state: { width: 720 }, version: 0 }),
    ),
  );
  await page.reload();
  await expect(dayColumn(page, monday)).toBeVisible();
  await page.keyboard.press("Backslash");
  await page.setViewportSize({ width: 700, height: 720 });
  await expect(timeline(page)).toHaveJSProperty("clientWidth", 0);

  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(dayColumn(page, monday)).toBeInViewport();
  await scrollByDays(page, 30);
  await expectFirstDay(page, addDays(monday, 30));
});

for (const [device, viewport] of [
  ["tablet", { width: 820, height: 1180 }],
  ["phone", { width: 390, height: 844 }],
] as const) {
  test.describe(`on a ${device}`, () => {
    test.use({ viewport, hasTouch: true, isMobile: true });

    test("shows the minimap and jumps to a tapped day", async ({ page }) => {
      await setUpSpace(page);
      await openTimelineAt(page, monday);
      const thumb = page.getByTestId("timeline-scrollbar-thumb");
      await expect(thumb).toHaveCSS("opacity", "1");

      const target = addDays(monday, -20);
      const tick = (await minimapTick(page, target).boundingBox())!;
      const thumbBox = (await thumb.boundingBox())!;
      await tap(
        page,
        tick.x + tick.width / 2,
        thumbBox.y + thumbBox.height / 2,
      );
      await expectFirstDay(page, target);
    });
  });
}

test.describe("across calendar edges", () => {
  // Clocks change on 1 November 2026 here.
  test.use({ timezoneId: "America/New_York" });

  test("shows each day once through a clock change and a new year", async ({
    page,
  }) => {
    await setUpSpace(page);

    const friday = new Date(2026, 9, 30);
    await openTimelineAt(page, friday);
    await expectFirstDay(page, friday);
    for (let i = 1; i < 6; i++) {
      const previous = addDays(friday, i - 1);
      await expect(dayColumn(page, addDays(friday, i))).toHaveCount(1);
      const end =
        (await dayLeft(page, previous))! + (await dayWidth(page, previous));
      await expect.poll(() => dayLeft(page, addDays(friday, i))).toBe(end);
    }

    const lastWeek = new Date(2026, 11, 30);
    await openTimelineAt(page, lastWeek);
    await expectFirstDay(page, lastWeek);
    await page.getByRole("button", { name: "Next day" }).click();
    await page.getByRole("button", { name: "Next day" }).click();
    await expectFirstDay(page, new Date(2027, 0, 1));
  });
});

async function setUpSpace(page: Page) {
  const spaceName = uniqueE2EName("E2E Timeline Space");
  await signupUser(page);
  await createSpace(page, spaceName);
  await openSpace(page, spaceName);
}

async function openTimeline(
  page: Page,
  { projectTitle }: { projectTitle?: string } = {},
) {
  await setUpSpace(page);
  if (projectTitle) await createProject(page, projectTitle);
  await page.getByRole("link", { name: "timeline", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/timeline/${ymd(monday)}`));
  await expect(dayColumn(page, monday)).toBeVisible();
}

async function openTimelineAt(page: Page, date: Date) {
  await page.goto(
    page.url().replace(/\/(dates|timeline)\/[^?]+/, `/timeline/${ymd(date)}`),
  );
  await expect(dayColumn(page, date)).toBeVisible();
}

function timeline(page: Page) {
  return page.locator("#timeline-days");
}

// A finger-sized touch, which Chrome moves onto a nearby element that
// handles clicks.
async function tap(page: Page, x: number, y: number) {
  const cdp = await page.context().newCDPSession(page);
  const touchPoints = [{ x, y, radiusX: 12, radiusY: 12 }];
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints,
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await cdp.detach();
}

function minimapTick(page: Page, date: Date) {
  return page.locator(
    `[data-testid="timeline-minimap-tick"][data-date="${ymd(date)}"]`,
  );
}

function navDate(page: Page) {
  return page.getByText(/^\d{2} [A-Z][a-z]{2} \d{4}$/);
}

// Loaded columns only: a day still loading renders a placeholder.
function dayColumn(page: Page, date: Date): Locator {
  return timeline(page)
    .locator('[data-column-model-type="dailyList"]')
    .filter({
      has: page.getByRole("button", {
        name: new RegExp(`^${format(date, "dd MMM")}`),
      }),
    });
}

// A day's slot in the row: its column, after the gap that opens a week.
function daySlot(page: Page, date: Date) {
  return dayColumn(page, date).locator("xpath=..");
}

async function dayWidth(page: Page, date: Date) {
  const box = await daySlot(page, date).boundingBox();
  return box!.width;
}

// How far the rendered days reach past the screen's right edge.
function daysPastRightEdge(page: Page) {
  return timeline(page).evaluate((el) => {
    const days = el.querySelectorAll("[data-day]");
    const last = days[days.length - 1];
    return (
      last.getBoundingClientRect().right - el.getBoundingClientRect().right
    );
  });
}

async function countScrollWrites(page: Page) {
  await timeline(page).evaluate((el) => {
    const native = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollLeft",
    )!;
    el.dataset.scrollWrites = "0";
    Object.defineProperty(el, "scrollLeft", {
      configurable: true,
      get: () => native.get!.call(el),
      set: (value: number) => {
        el.dataset.scrollWrites = String(Number(el.dataset.scrollWrites) + 1);
        native.set!.call(el, value);
      },
    });
  });
}

function scrollWrites(page: Page) {
  return timeline(page).evaluate((el) => Number(el.dataset.scrollWrites));
}

async function renderedDayCount(page: Page) {
  return timeline(page).locator("[data-day]").count();
}

// The closed stash's tab pads the timeline's left edge.
function timelineInset(page: Page) {
  return timeline(page).evaluate((el) =>
    parseFloat(getComputedStyle(el).paddingLeft),
  );
}

async function dayLeft(page: Page, date: Date) {
  if ((await daySlot(page, date).count()) === 0) return null;
  const [column, scroller, inset] = await Promise.all([
    daySlot(page, date).boundingBox(),
    timeline(page).boundingBox(),
    timelineInset(page),
  ]);
  return column && scroller ? Math.round(column.x - scroller.x - inset) : null;
}

async function expectFirstDay(page: Page, date: Date) {
  await expect(navDate(page)).toHaveText(label(date));
  await expect.poll(() => dayLeft(page, date)).toBe(0);
}

// Days from this week's Monday to the first day on screen.
async function firstDayOffset(page: Page) {
  return differenceInCalendarDays(await shownDay(page), monday);
}

async function scrollByPixels(page: Page, pixels: number) {
  const box = (await timeline(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const step = Math.sign(pixels) * COLUMN_WIDTH * 2;
  for (let left = pixels; left !== 0; ) {
    const delta = Math.abs(left) > Math.abs(step) ? step : left;
    const shown = await navDate(page).innerText();
    await page.mouse.wheel(delta, 0);
    left -= delta;
    // A wheel past the scrollable end is lost, so wait for days to follow.
    if (delta === step) await expect(navDate(page)).not.toHaveText(shown);
  }
}

// Days differ in width, so this scrolls until the day lands first.
async function scrollByDays(page: Page, days: number) {
  const target = addDays(await shownDay(page), days);
  for (;;) {
    const left = await dayLeft(page, target);
    if (left === 0) return;
    if (left !== null) {
      // Again if the days moved meanwhile, as when a panel slides open.
      await scrollByPixels(page, left);
      await expect.poll(() => dayLeft(page, target)).not.toBe(left);
      continue;
    }
    const ahead = differenceInCalendarDays(target, await shownDay(page));
    if (Math.abs(ahead) <= 3) {
      await expect.poll(() => dayLeft(page, target)).not.toBeNull();
    } else {
      await scrollByPixels(page, Math.sign(ahead) * COLUMN_WIDTH * 2);
    }
  }
}

async function shownDay(page: Page) {
  return parse(await navDate(page).innerText(), "dd MMM yyyy", monday);
}

async function pickDate(page: Page, shown: Date, date: Date) {
  await navDate(page).click();
  const calendar = page.locator('[data-slot="calendar"]');
  await expect(calendar).toBeVisible();
  const months = differenceInCalendarMonths(date, shown);
  for (let i = 0; i < months; i++) {
    await calendar.getByRole("button", { name: /next month/i }).click();
  }
  await calendar
    .getByRole("button", { name: new RegExp(format(date, "PPPP")) })
    .click();
  await expect(calendar).toBeHidden();
}

// Empty days other than today start folded, so this uses the add button.
async function addTaskByEmptyDay(page: Page, date: Date, title: string) {
  await dayColumn(page, date)
    .getByRole("button", { name: "Add task", exact: true })
    .click();
  await page.getByLabel("Edit task title").fill(title);
  await page.keyboard.press("Escape");
  await expect(dayColumn(page, date)).toContainText(title);
}

function label(date: Date) {
  return format(date, "dd MMM yyyy");
}

function ymd(date: Date) {
  return format(date, "yyyy-MM-dd");
}
