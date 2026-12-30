import { expect, test, type Page } from "playwright/test";
import {
  appUrl,
  emailOf,
  idps,
  pocketIdLoginCode,
  userPassword,
  type Idp,
  type Username,
} from "../../../../scripts/e2e-oidc/idps";
import { E2E_PASSWORD, signOutUser, signupUser } from "../helpers";

const accountId = (page: Page) =>
  page.evaluate(() => localStorage.getItem("user_id"));

async function logIn(popup: Page, idp: Idp, username: Username) {
  switch (idp.id) {
    case "keycloak":
      await popup.getByLabel("Username or email").fill(username);
      await popup.getByLabel("Password", { exact: true }).fill(userPassword);
      await popup.getByRole("button", { name: "Sign In" }).click();
      return;
    case "authentik":
      await popup.getByLabel("Email or Username").fill(username);
      await popup.getByRole("button", { name: "Log in" }).click();
      await popup.getByLabel("Password", { exact: true }).fill(userPassword);
      await popup.getByRole("button", { name: "Continue" }).click();
      return;
    case "authelia":
      await popup.getByLabel("Username").fill(username);
      await popup.getByRole("textbox", { name: "Password" }).fill(userPassword);
      await popup.getByRole("button", { name: "Sign in" }).click();
      return;
    case "pocketid":
      await popup.getByRole("link", { name: "Other ways to sign in" }).click();
      await popup.getByRole("link", { name: "Enter a login code" }).click();
      await popup
        .getByLabel("Login code")
        .fill(await pocketIdLoginCode(username));
      await popup.getByRole("button", { name: "Sign in", exact: true }).click();
      // Its answer would outlive the cookies.
      await popup
        .getByRole("checkbox", { name: "Don’t ask again in this browser" })
        .uncheck();
      await popup
        .getByRole("button", { name: "Stay signed in", exact: true })
        .click();
      return;
  }
}

// Always through the provider's login page: its session from an earlier sign-in
// is dropped first. The app keeps its own session in localStorage.
async function throughPopup(
  page: Page,
  button: string,
  idp: Idp,
  username: Username,
) {
  await page.context().clearCookies();
  const opened = page.waitForEvent("popup");
  await page.getByRole("button", { name: button, exact: true }).click();
  const popup = await opened;
  const closed = popup.waitForEvent("close");
  await logIn(popup, idp, username);
  await closed;
}
const continueWith = (page: Page, idp: Idp, username: Username) =>
  throughPopup(page, `Continue with ${idp.name}`, idp, username);

async function connect(
  page: Page,
  idp: Idp,
  username: Username,
  password: string,
) {
  const button = page.getByRole("button", { name: `Connect ${idp.name}` });
  await button.click();
  await page.getByLabel("Password is required to proceed").fill(password);
  await throughPopup(page, `Connect ${idp.name}`, idp, username);
  await page.getByRole("button", { name: "Confirm connection" }).click();
  await expect(page.getByRole("status")).toContainText(
    `${idp.name} is connected`,
  );
}

async function expectSignedIn(page: Page, id?: string | null) {
  await expect(page).toHaveURL(/\/spaces\/?$/);
  if (id) expect(await accountId(page)).toBe(id);
}

for (const idp of idps) {
  test.describe(idp.name, () => {
    test("creates an account and returns to it", async ({ page }) => {
      await page.goto("/signup");
      await continueWith(page, idp, "newcomer");
      await expectSignedIn(page);
      const id = await accountId(page);

      await page.goto("/account");
      await expect(
        page.getByText(`Connected as ${emailOf(idp, "newcomer")}`),
      ).toBeVisible();
      await expect(
        page.getByText(
          idp.verifiesEmail ? "Email confirmed" : "Email not confirmed",
        ),
      ).toBeVisible();

      await page.goto("/spaces");
      await signOutUser(page);
      await continueWith(page, idp, "newcomer");
      await expectSignedIn(page, id);
    });

    test("links an existing account only by a verified email", async ({
      page,
    }) => {
      await signupUser(page, { email: emailOf(idp, "member") });
      const id = await accountId(page);
      await signOutUser(page);
      await continueWith(page, idp, "member");
      if (idp.verifiesEmail) await expectSignedIn(page, id);
      else
        await expect(page.getByRole("alert")).toContainText(
          "An account with this email already exists",
        );
    });

    test("connects to an account with another email", async ({ page }) => {
      await signupUser(page);
      const id = await accountId(page);
      await page.goto("/account");
      await connect(page, idp, "linker", E2E_PASSWORD);
      await page.goto("/spaces");
      await signOutUser(page);
      await continueWith(page, idp, "linker");
      await expectSignedIn(page, id);
    });
  });
}

test.describe("without password sign-in", () => {
  test.use({ baseURL: appUrl("ssoOnly") });

  test("one account signs in through every provider", async ({ page }) => {
    const verifying = idps.filter((idp) => idp.verifiesEmail);
    const others = idps.filter((idp) => !idp.verifiesEmail);

    await page.goto("/login");
    await expect(
      page.getByRole("button", { name: /^Continue with/ }),
    ).toHaveCount(idps.length);
    await expect(page.getByLabel("Password")).toHaveCount(0);

    let id: string | null = null;
    for (const idp of verifying) {
      await continueWith(page, idp, "shared");
      await expectSignedIn(page, id);
      id = await accountId(page);
      await signOutUser(page);
    }
    for (const idp of others) {
      await continueWith(page, idp, "shared");
      await expect(page.getByRole("alert")).toContainText(
        `${idp.name} did not confirm the address`,
      );
    }

    await continueWith(page, verifying[0], "shared");
    await expectSignedIn(page, id);
    await page.goto("/account");
    await page.getByLabel("New password").fill(E2E_PASSWORD);
    await page.getByRole("button", { name: "Set password" }).click();
    await expect(page.getByRole("status")).toContainText(
      "Your password is set",
    );
    for (const idp of others) {
      await connect(page, idp, "shared", E2E_PASSWORD);
      await page.goto("/spaces");
      await signOutUser(page);
      await continueWith(page, idp, "shared");
      await expectSignedIn(page, id);
      await page.goto("/account");
    }

    const disconnect = page.getByRole("button", {
      name: `Disconnect ${verifying[0].name}`,
    });
    await disconnect.click();
    await page.getByLabel("Password is required to proceed").fill(E2E_PASSWORD);
    await disconnect.click();
    await expect(page.getByRole("status")).toContainText(
      `${verifying[0].name} is disconnected`,
    );
  });

  test("the password reset pages offer no form", async ({ page }) => {
    for (const path of ["/forgot-password", "/reset-password"]) {
      await page.goto(path);
      await expect(page.getByRole("alert")).toContainText(
        "signs in only through its sign-in providers",
      );
    }
  });
});
