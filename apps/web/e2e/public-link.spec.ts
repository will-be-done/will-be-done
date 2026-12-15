import { expect, test, type Page } from "playwright/test";
import {
  closeSpaceSettings,
  createSpace,
  createTodayTask,
  openSpace,
  openSpaceSettingsMenu,
  signupUser,
  taskItem,
  uniqueE2EName,
  waitForSpaceOnServer,
} from "./helpers";

const openMembers = async (page: Page) => {
  await openSpaceSettingsMenu(page);
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link", { name: "Members", exact: true })
    .click();
  return page.getByRole("switch", { name: "Anyone with the link can view" });
};

test("anyone with the public link views the space live, without an account", async ({
  browser,
}) => {
  const owner = await (await browser.newContext()).newPage();
  await signupUser(owner);
  const spaceName = uniqueE2EName("Public");
  await createSpace(owner, spaceName);
  await openSpace(owner, spaceName);
  await createTodayTask(owner, "Shared before");
  await waitForSpaceOnServer(owner);

  const publicLink = await openMembers(owner);
  await expect(publicLink).not.toBeChecked();
  await publicLink.click();
  await expect(publicLink).toBeChecked();
  const link = (await owner
    .getByRole("main")
    .locator("code", { hasText: "/shared#token=" })
    .textContent())!;
  await closeSpaceSettings(owner);

  const guest = await (await browser.newContext()).newPage();
  await guest.goto(link);
  await expect(guest).toHaveURL(/\/spaces\/[^/]+\/dates/);
  await expect(taskItem(guest, "Shared before")).toBeVisible();
  await expect(guest.getByText("View only")).toBeVisible();
  await guest.getByRole("button", { name: "Space menu" }).click();
  await expect(guest.getByRole("menuitem", { name: "Settings" })).toHaveCount(
    0,
  );
  await guest.keyboard.press("Escape");
  await expect(guest.getByRole("link", { name: "Sign in" })).toBeVisible();

  // Changes reach the guest without a reload.
  await createTodayTask(owner, "Shared after");
  await expect(taskItem(guest, "Shared after")).toBeVisible({
    timeout: 15_000,
  });

  await (await openMembers(owner)).click();
  await expect(
    owner.getByRole("switch", { name: "Anyone with the link can view" }),
  ).not.toBeChecked();
  await guest.goto(link);
  await expect(
    guest.getByRole("heading", { name: "This link doesn't work" }),
  ).toBeVisible();
});
