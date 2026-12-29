import { defineConfig, devices } from "playwright/test";
import { appUrl } from "../../scripts/e2e-oidc/idps";

const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

// Signs in through real identity providers running in Docker.
export default defineConfig({
  testDir: "./e2e/oidc",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // Accounts live as long as the servers, so a retry would not start fresh.
  retries: 0,
  timeout: 60_000,
  reporter: process.env.CI ? [["github"], ["html"]] : "list",
  use: {
    ...devices["Desktop Chrome"],
    launchOptions: executablePath ? { executablePath } : undefined,
    baseURL: appUrl("password"),
    // Authelia's certificate is self-signed.
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "pnpm exec tsx ../../scripts/e2e-oidc/server.ts",
    url: `${appUrl("password")}/api/health`,
    reuseExistingServer: false,
    timeout: 300_000,
    // Lets the script remove its containers.
    gracefulShutdown: { signal: "SIGTERM", timeout: 30_000 },
  },
});
