// Playwright's web server for e2e/oidc: starts the identity providers in
// Docker, then the real API and web app against them, once with password
// sign-in and once without.
import {
  execFile,
  execFileSync,
  spawn,
  type ChildProcess,
} from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  appUrl,
  clientId,
  clientSecret,
  idps,
  seedPocketId,
  servers,
  writeConfigs,
} from "./idps";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wbd-e2e-oidc-"));
const children: ChildProcess[] = [];

const compose = (...args: string[]) =>
  execFileSync("docker", ["compose", "-f", `${here}/compose.yaml`, ...args], {
    env: { ...process.env, E2E_OIDC_DIR: dir },
    stdio: "inherit",
  });

// Not execFileSync, which would hold back a stop signal until it returns.
async function composeUp() {
  const child = spawn(
    "docker",
    [
      "compose",
      "-f",
      `${here}/compose.yaml`,
      "up",
      "--detach",
      "--wait",
      "--force-recreate",
    ],
    { env: { ...process.env, E2E_OIDC_DIR: dir }, stdio: "inherit" },
  );
  const [code] = (await once(child, "exit")) as [number | null];
  if (code !== 0 && !stopping)
    throw new Error(`docker compose up exited with ${code}`);
}

let stopping = false;
async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  // The API writes its database until it exits, which would refill `dir`.
  await Promise.all(
    children
      .filter((child) => child.exitCode === null && child.kill())
      .map((child) => once(child, "exit")),
  );
  try {
    if (code) compose("logs", "--tail", "40");
    // Last, because Playwright may not wait for it; Compose finishes on its own.
    fs.rmSync(dir, { recursive: true, force: true });
    compose("down", "--volumes", "--timeout", "1");
  } finally {
    process.exit(code);
  }
}
process.on("SIGINT", () => void stop(0));
process.on("SIGTERM", () => void stop(0));

function start(
  name: string,
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  const child = spawn(command, args, {
    cwd: path.join(root, cwd),
    // Bun sends even localhost through a developer's HTTP_PROXY otherwise.
    env: { ...process.env, NO_PROXY: "localhost,127.0.0.1", ...env },
    stdio: "inherit",
  });
  child.on("exit", (code) => {
    if (stopping) return;
    console.error(`[${name}] exited with ${code}`);
    void stop(1);
  });
  children.push(child);
}

async function ready(url: string, ca?: string) {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    try {
      // Node's fetch takes no CA certificate.
      await promisify(execFile)(
        "curl",
        ["-fsS", "-o", "/dev/null", ...(ca ? ["--cacert", ca] : []), url],
        { timeout: 5000 },
      );
      console.log(`Ready: ${url}`);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function startApp(server: keyof typeof servers, certificate: string) {
  const { apiPort, webPort } = servers[server];
  const db = path.join(dir, server);
  fs.mkdirSync(db);
  start(`api ${server}`, "bun", ["run", "src/start.ts"], "apps/api", {
    NODE_ENV: "development",
    NODE_EXTRA_CA_CERTS: certificate,
    PORT: String(apiPort),
    WBD_DB_ENGINE: "sqlite",
    WBD_DB_PATH: db,
    WBD_ATTACHMENTS_PATH: path.join(db, "attachments"),
    WBD_CF_CAPTCHA_ENABLED: "false",
    WBD_BACKUP_S3_ENABLED: "false",
    WBD_RATE_LIMIT_ENABLED: "false",
    WBD_GOOGLE_CLIENT_ID: "",
    WBD_GOOGLE_CLIENT_SECRET: "",
    WBD_GOOGLE_PUBLIC_APP_URL: "",
    WBD_EMAIL_RESEND_API_KEY: "",
    WBD_EMAIL_FROM: "",
    WBD_EMAIL_PUBLIC_APP_URL: "",
    WBD_PASSWORD_LOGIN: String(server === "password"),
    WBD_OIDC_PUBLIC_APP_URL: appUrl(server),
    WBD_OIDC_PROVIDERS: idps.map(({ id }) => id).join(","),
    ...Object.fromEntries(
      idps.flatMap(({ id, name, issuer }) =>
        Object.entries({
          ISSUER: issuer,
          CLIENT_ID: clientId,
          CLIENT_SECRET: clientSecret,
          NAME: name,
          LINK_BY_EMAIL: "true",
        }).map(([key, value]) => [
          `WBD_OIDC_${id.toUpperCase()}_${key}`,
          value,
        ]),
      ),
    ),
  });
  start(
    `web ${server}`,
    "pnpm",
    `exec vite --host 127.0.0.1 --port ${webPort} --strictPort`.split(" "),
    "apps/web",
    { VITE_API_PORT: String(apiPort) },
  );
}

async function main() {
  const { certificate } = writeConfigs(dir);
  // Fails at once when a container exits.
  await composeUp();
  await Promise.all(
    idps.map(({ issuer }) =>
      ready(
        `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
        certificate,
      ),
    ),
  );
  await seedPocketId();
  startApp("ssoOnly", certificate);
  await ready(`${appUrl("ssoOnly")}/api/health`);
  // Playwright waits for this one, so it starts last.
  startApp("password", certificate);
}

main().catch((error: unknown) => {
  console.error(error);
  void stop(1);
});
