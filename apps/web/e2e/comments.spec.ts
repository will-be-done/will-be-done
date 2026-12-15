import { expect, test } from "playwright/test";
import {
  createSpace,
  createTodayTask,
  openSpace,
  openSpaceSettingsMenu,
  openTaskDetails,
  signupUser,
  solidPng,
  taskItem,
  uniqueE2EName,
  waitForSpaceOnServer,
} from "./helpers";

test("adds, edits, replies to, and deletes a task's comments", async ({
  page,
}) => {
  const spaceName = uniqueE2EName("Comments");
  const taskTitle = uniqueE2EName("Task with comments");
  await signupUser(page);
  await createSpace(page, spaceName);
  await openSpace(page, spaceName);
  await createTodayTask(page, taskTitle);
  await openTaskDetails(page, taskTitle);

  const comments = page.getByTestId("item-comments");
  const composer = comments.getByLabel("New comment");
  await composer.click();
  await page.keyboard.type("First **remark**");
  await comments.getByRole("button", { name: "Comment" }).click();
  await composer.click();
  await page.keyboard.type("Second remark");
  await page.keyboard.press("Shift+Enter");

  const rows = comments.getByTestId("item-comment");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator("strong")).toHaveText("remark");
  await expect(rows.nth(0).getByTestId("item-comment-author")).toHaveText(
    "You",
  );
  await expect(composer).toHaveText("");

  // Clicking the text does not edit; the Edit button does.
  const text = (index: number) => rows.nth(index).getByLabel("Comment text");
  await expect(text(1)).toHaveAttribute("contenteditable", "false");
  const act = async (index: number, name: string) => {
    await rows.nth(index).hover();
    await rows.nth(index).getByRole("button", { name }).click();
  };
  await act(1, "Edit comment");
  await expect(text(1)).toHaveAttribute("contenteditable", "true");
  await page.keyboard.type(" edited");
  await page.keyboard.press("Escape");
  await expect(text(1)).toHaveAttribute("contenteditable", "false");
  await expect(rows.nth(1).getByTestId("item-comment-edited")).toBeVisible();
  await expect(rows.nth(0).getByTestId("item-comment-edited")).toHaveCount(0);

  // Replies, including a reply to a reply, join the first comment's thread.
  const threads = comments.getByTestId("item-comment-thread");
  await act(0, "Reply to comment");
  await page.keyboard.type("A reply");
  await page.keyboard.press("Shift+Enter");
  const firstThread = threads.nth(0).getByTestId("item-comment");
  await expect(firstThread).toHaveCount(2);
  await act(1, "Reply to comment");
  await page.keyboard.type("Another reply");
  await page.keyboard.press("Shift+Enter");
  await expect(firstThread).toHaveCount(3);
  await expect(threads).toHaveCount(2);
  await page.screenshot({ path: test.info().outputPath("comments.png") });

  await page.reload();
  // Comments show as soon as the task is selected, without visiting the panel.
  await taskItem(page, taskTitle).click();
  await expect(rows).toHaveCount(4);
  await expect(firstThread).toHaveCount(3);
  await expect(threads.nth(1)).toContainText("Second remark edited");

  // Emptying a comment deletes it, with undo.
  await act(3, "Edit comment");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(3);
  await page
    .locator("[data-sonner-toast]", { hasText: "was deleted" })
    .getByRole("button", { name: "Undo", exact: true })
    .click();
  await expect(rows).toHaveCount(4);

  // Deleting a comment deletes its replies, and one undo brings them back.
  await act(0, "Delete comment");
  await expect(rows).toHaveCount(1);
  await expect(rows.nth(0)).toContainText("Second remark edited");
  await page
    .locator("[data-sonner-toast]", { hasText: "3 comments were deleted" })
    .getByRole("button", { name: "Undo", exact: true })
    .click();
  await expect(firstThread).toHaveCount(3);
});

test("comments show their files, which stay out of the item's files", async ({
  page,
}) => {
  const spaceName = uniqueE2EName("Comment files");
  const taskTitle = uniqueE2EName("Task with comment files");
  await signupUser(page);
  await createSpace(page, spaceName);
  await openSpace(page, spaceName);
  await createTodayTask(page, taskTitle);
  await openTaskDetails(page, taskTitle);

  const comments = page.getByTestId("item-comments");
  const composer = comments.getByLabel("New comment");
  await composer.click();
  await page.keyboard.type("Look ");
  await composer.evaluate(
    (element, bytes) => {
      const data = new DataTransfer();
      data.items.add(
        new File([new Uint8Array(bytes)], "shot.png", { type: "image/png" }),
      );
      element.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true }),
      );
    },
    [...solidPng(160, 100)],
  );
  const pick = async (scope: typeof comments, name: string) => {
    const chooser = page.waitForEvent("filechooser");
    await scope.getByRole("button", { name: "Attach file" }).click();
    await (
      await chooser
    ).setFiles({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
  };
  await pick(comments, "notes.txt");
  await expect(
    composer.getByRole("button", { name: "notes.txt" }),
  ).toBeVisible();
  await comments.getByRole("button", { name: "Comment", exact: true }).click();

  const row = comments.getByTestId("item-comment");
  const image = row.locator('img[alt="shot.png"]');
  expect(
    await image.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      return img.naturalWidth;
    }),
  ).toBe(160);
  await expect(row.getByRole("button", { name: "notes.txt" })).toBeVisible();
  await comments.screenshot({
    path: test.info().outputPath("comment-files.png"),
  });
  await expect(
    page.getByRole("button", { name: /Open (shot|notes)/ }),
  ).toHaveCount(0);
  await expect(page.getByTestId("item-cover")).toHaveCount(0);

  // Edit mode has its own paperclip.
  const text = row.getByLabel("Comment text");
  await row.hover();
  await row.getByRole("button", { name: "Edit comment" }).click();
  // Reachable by keyboard without ending the edit.
  await page.keyboard.press("Shift+Tab");
  await expect(row.getByRole("button", { name: "Attach file" })).toBeFocused();
  await expect(text).toHaveAttribute("contenteditable", "true");
  await pick(row, "later.txt");
  await expect(text.getByRole("button", { name: "later.txt" })).toBeVisible();
  await text.click();
  await page.keyboard.press("Escape");
  await expect(text).toHaveAttribute("contenteditable", "false");

  // Removing the files from the text removes them from the comment.
  await row.hover();
  await row.getByRole("button", { name: "Edit comment" }).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("No files");
  await page.keyboard.press("Escape");
  await expect(text).toHaveAttribute("contenteditable", "false");
  await expect(text).toHaveText("No files");
  await expect(row.locator("img, [data-rich-text-atom]")).toHaveCount(0);
});

test("a viewer reads comments but cannot add, reply, edit, or delete", async ({
  browser,
}) => {
  const owner = await (await browser.newContext()).newPage();
  await signupUser(owner);
  const spaceName = uniqueE2EName("Viewer comments");
  const taskTitle = uniqueE2EName("Commented task");
  await createSpace(owner, spaceName);
  await openSpace(owner, spaceName);
  await createTodayTask(owner, taskTitle);
  await openTaskDetails(owner, taskTitle);
  const ownerComments = owner.getByTestId("item-comments");
  await ownerComments.getByLabel("New comment").click();
  await owner.keyboard.type("Visible to viewers");
  await owner.keyboard.press("Shift+Enter");
  await expect(ownerComments.getByTestId("item-comment")).toHaveCount(1);
  await waitForSpaceOnServer(owner);

  await openSpaceSettingsMenu(owner);
  await owner
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link", { name: "Members", exact: true })
    .click();
  await owner
    .getByRole("switch", { name: "Anyone with the link can view" })
    .click();
  const link = (await owner
    .getByRole("main")
    .locator("code", { hasText: "/shared#token=" })
    .textContent())!;

  const guest = await (await browser.newContext()).newPage();
  await guest.goto(link);
  await openTaskDetails(guest, taskTitle);
  const comments = guest.getByTestId("item-comments");
  const row = comments.getByTestId("item-comment");
  await expect(row).toContainText("Visible to viewers");
  await expect(row.getByLabel("Comment text")).toHaveAttribute(
    "contenteditable",
    "false",
  );
  await expect(row.getByRole("button")).toHaveCount(0);
  await expect(comments.getByLabel("New comment")).toHaveCount(0);
});
