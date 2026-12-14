import { expect, test } from "playwright/test";
import {
  createSpace,
  createTodayTask,
  openSpace,
  openTaskDetails,
  signupUser,
  uniqueE2EName,
} from "./helpers";

test("adds, edits, and deletes a task's comments", async ({ page }) => {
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

  await rows.nth(1).getByLabel("Edit comment").click();
  await page.keyboard.type(" edited");
  await page.keyboard.press("Escape");
  await page.screenshot({ path: test.info().outputPath("comments.png") });

  await page.reload();
  await openTaskDetails(page, taskTitle);
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText("Second remark edited");

  await rows.nth(0).hover();
  await rows.nth(0).getByRole("button", { name: "Delete comment" }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows.nth(0)).toContainText("Second remark edited");
});
