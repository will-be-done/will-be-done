import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DB,
  defineTable,
  insert,
  type TableDefinition,
  asyncDispatch,
  execAsync,
  selectAsync,
  selectFrom,
  upsert,
  v,
} from "@will-be-done/hyperdb";
import { AsyncSqlDriver } from "@will-be-done/hyperdb/drivers/sqlite";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import { createAppRouter, type AppRouter } from "../appRouter";
import { createServer } from "../server";
import { usersTable, tokensTable } from "../slices/tables";
import {
  backfillUserEmails,
  getUserById,
  register,
  revokeToken,
} from "../slices/authSlice";
import { authenticateBearerToken } from "../services/authentication";
import { action } from "../builders";
import { accountEmailTables, emailChallengesTable } from "../email/tables";
import { createAccountEmailService } from "../email/service";
import {
  googleIssuer,
  signInFlowsTable,
  userIdentitiesTable,
  type SignInProfile,
} from "./tables";
import {
  googleDefinition,
  oidcDefinition,
  type SignInService,
} from "./service";
import { createSignInProviders } from "./registry";
import type { BackendAnalyticsEvent } from "../analytics";
import {
  hashSecret,
  identitiesOfUser,
  migrateGoogleIdentities,
  setConfirmationPassword,
} from "./actions";
import {
  parseGoogleConfig,
  resolveGoogleAppUrl,
  type GoogleConfig,
} from "./googleConfig";
import { parseSignInConfig, type OidcProviderConfig } from "./config";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function rejects(promise: Promise<unknown>, message?: string) {
  let error: unknown;
  try {
    await promise;
  } catch (cause) {
    error = cause;
  }
  expect(error).toBeInstanceOf(Error);
  if (message) expect((error as Error).message).toContain(message);
}
const config = {
  clientId: "test-client",
  clientSecret: "test-secret",
  appUrl: "http://127.0.0.1:5174",
};
const emailConfig = {
  apiKey: "test-only",
  from: "accounts@example.com",
  appUrl: config.appUrl,
};
const password = "test-password-123";
const changeUser = action({
  name: "changeUserForGoogleTest",
  args: { id: v.string(), verified: v.boolean() },
  handler: function* ({ id, verified }) {
    const user = (yield* getUserById({ id }))!;
    yield* upsert(usersTable, [
      {
        ...user,
        ...(verified ? { emailVerifiedAt: new Date().toISOString() } : {}),
      },
    ]);
  },
});

async function fixture(
  path = ":memory:",
  userTable: TableDefinition = usersTable,
  googleConfig: GoogleConfig = config,
  {
    passwordLogin = true,
    oidc = [],
    email = true,
  }: {
    passwordLogin?: boolean;
    oidc?: OidcProviderConfig[];
    email?: boolean;
  } = {},
) {
  const sql = new Database(path);
  const db = new DB(
    new AsyncSqlDriver({
      async exec(query, params) {
        sql.run(query, params ?? []);
      },
      prepare(query) {
        const statement = sql.prepare(query);
        return {
          values: async (params) =>
            statement.values(...params) as (
              | string
              | number
              | Uint8Array
              | null
            )[][],
          finalize: () => statement.finalize(),
        };
      },
    }),
  );
  await execAsync(
    db.loadTables([
      userTable,
      tokensTable,
      signInFlowsTable,
      userIdentitiesTable,
      ...accountEmailTables,
    ]),
  );
  cleanup.push(() => sql.close());
  let time = Date.now();
  let profile: SignInProfile = {
    subject: "google-user-1",
    email: "person@gmail.com",
    emailAuthoritative: true,
  };
  const events: BackendAnalyticsEvent[] = [];
  const options = {
    now: () => time,
    emailConfig: email ? emailConfig : undefined,
    analytics: {
      capture: (event: BackendAnalyticsEvent) => events.push(event),
      shutdown: async () => {},
    },
  };
  const provider = {
    authorizationUrl: async (flow: { id: string }) =>
      `https://accounts.google.test/authorize?state=${flow.id}`,
    async verify({ code }: { code: string }) {
      if (code !== "valid") throw new Error("Invalid token");
      return profile;
    },
  };
  const providers = createSignInProviders(
    db,
    [
      googleDefinition(googleConfig, provider),
      ...oidc.map((entry) =>
        oidcDefinition(entry, googleConfig.appUrl, provider),
      ),
    ],
    { ...options, passwordLogin },
  );
  const google = providers.byId.get("google")!;
  const router = createAppRouter({
    mainDB: db,
    captchaConfig: null,
    signIn: providers,
    accountEmail: email
      ? createAccountEmailService(db, emailConfig)
      : undefined,
  });
  const publicCaller = router.createCaller({ user: null });
  const user = async (id: string) =>
    selectAsync(db, { selector: getUserById, args: { id } });
  const identity = async (userId: string, issuer = googleIssuer) =>
    (
      await selectAsync(db, { selector: identitiesOfUser, args: { userId } })
    ).find((row) => row.issuer === issuer);
  async function passwordAccount(email = "app@example.com", verified = true) {
    const account = await asyncDispatch(
      db,
      register({ email, hashedPassword: await Bun.password.hash(password) }),
    );
    await asyncDispatch(db, changeUser({ id: account.userId, verified }));
    return {
      ...account,
      caller: router.createCaller({
        user: { id: account.userId, email },
        tokenId: account.token,
      }),
    };
  }
  async function ready(
    session?: { userId: string; tokenId: string },
    service: SignInService = google,
  ) {
    const flow = await service.begin(session, { desktop: true });
    const url = new URL(flow.launchUrl);
    await service.launch(
      flow.id,
      url.searchParams.get("launch")!,
      "browser-cookie",
      { loopbackPort: 49152 },
    );
    const completion = await service.callback(flow.id, "browser-cookie", {
      code: "valid",
    });
    return { ...flow, completion };
  }
  return {
    db,
    google,
    provider,
    providers,
    identity,
    events,
    router,
    publicCaller,
    user,
    passwordAccount,
    ready,
    options,
    setProfile: (next: SignInProfile) => {
      profile = next;
    },
    advance: (milliseconds: number) => {
      time += milliseconds;
    },
  };
}

describe("Google accounts", () => {
  test("signup is passwordless; stable subject wins over changed email and cannot be replayed", async () => {
    const f = await fixture();
    const flow = await f.ready();
    const result = await f.publicCaller.signIn.completeSignIn({
      ...flow,
      provider: "google",
    });
    const user = (await f.user(result.userId))!;
    expect(user.password).toBeUndefined();
    expect(user.emailVerifiedAt).toBeString();
    expect(user.email).toBe("person@gmail.com");
    expect(
      await authenticateBearerToken(`Bearer ${result.token}`, f.db),
    ).toMatchObject({ id: user.id });
    await rejects(f.google.completeSignIn(flow));
    await rejects(
      f.publicCaller.login({ email: user.email, password }),
      "Invalid credentials",
    );
    f.setProfile({
      subject: "google-user-1",
      email: "changed@gmail.com",
      emailAuthoritative: true,
    });
    const again = await f.google.completeSignIn(await f.ready());
    expect(again.userId).toBe(user.id);
    expect((await f.user(user.id))!.email).toBe(user.email);
    expect((await f.identity(user.id))!.email).toBe("changed@gmail.com");
    expect(f.events).toEqual([
      {
        name: "user_signed_up",
        distinctId: user.id,
        properties: { captcha_enabled: false, auth_method: "google" },
      },
      {
        name: "login_succeeded",
        distinctId: user.id,
        properties: { auth_method: "google" },
      },
    ]);
  });

  test("same email rejects Google signin, including case differences, without issuing a token", async () => {
    const f = await fixture();
    const account = await f.passwordAccount("Person@Gmail.com");
    const flow = await f.ready();
    await rejects(
      f.google.completeSignIn(flow),
      "Sign in with your existing method",
    );
    expect(await f.identity(account.userId)).toBeUndefined();
    await rejects(
      f.publicCaller.register({ email: "person@gmail.com", password }),
      "User already exists",
    );
    const tokens = action({
      name: "googleTestTokens",
      args: {},
      handler: function* () {
        return yield* selectFrom(tokensTable, "byUserId").where((q) =>
          q.eq("userId", account.userId),
        );
      },
    });
    expect(await asyncDispatch(f.db, tokens({}))).toHaveLength(1);
  });

  test("linking requires the original session and current password, and preserves app email", async () => {
    const f = await fixture();
    const account = await f.passwordAccount();
    const session = { userId: account.userId, tokenId: account.token };
    const flow = await f.ready(session);
    await rejects(
      f.google.completeLink(flow, session, "wrong-password"),
      "Incorrect password",
    );
    await rejects(
      f.publicCaller.signIn.completeLink({
        ...flow,
        password,
        provider: "google",
      }),
    );
    const other = await f.passwordAccount("other@example.com");
    await rejects(
      other.caller.signIn.completeLink({
        ...flow,
        password,
        provider: "google",
      }),
    );
    await account.caller.signIn.completeLink({
      ...flow,
      password,
      provider: "google",
    });
    expect((await f.user(account.userId))!.email).toBe("app@example.com");
    expect((await f.identity(account.userId))!.email).toBe("person@gmail.com");
    expect((await f.google.completeSignIn(await f.ready())).userId).toBe(
      account.userId,
    );
    const conflicting = await f.ready({
      userId: other.userId,
      tokenId: other.token,
    });
    await rejects(
      other.caller.signIn.completeLink({
        ...conflicting,
        password,
        provider: "google",
      }),
      "another user",
    );
    await account.caller.signIn.disconnect({ password, provider: "google" });
    expect(await f.identity(account.userId)).toBeUndefined();
    expect(await f.google.completeSignIn(await f.ready())).toBeDefined();
  });

  test("revocation during linking prevents completion; disconnect needs verified email", async () => {
    const f = await fixture();
    const account = await f.passwordAccount("unverified@example.com", false);
    const session = { userId: account.userId, tokenId: account.token };
    await f.google.completeLink(await f.ready(session), session, password);
    await rejects(f.google.disconnect(session, password), "Confirm your email");
    const pending = await f.ready(session);
    await asyncDispatch(
      f.db,
      revokeToken({ userId: account.userId, tokenId: account.token }),
    );
    await rejects(f.google.completeLink(pending, session, password));
  });

  test("non-authoritative email stays unverified; password reset establishes a password", async () => {
    const f = await fixture();
    f.setProfile({
      subject: "external",
      email: "external@example.com",
      emailAuthoritative: false,
    });
    const account = await f.google.completeSignIn(await f.ready());
    expect((await f.user(account.userId))!.emailVerifiedAt).toBeUndefined();
    // A real email challenge must be consumed, even for a passwordless account.
    await f.publicCaller.requestPasswordReset({
      email: "external@example.com",
    });
    const token = "test-email-recovery-secret";
    const setChallenge = action({
      name: "googleTestResetToken",
      args: {},
      handler: function* () {
        const challenge = (yield* selectFrom(
          emailChallengesTable,
          "byUserId",
        ).where((q) => q.eq("userId", account.userId))).find(
          (row) => row.purpose === "passwordReset",
        )!;
        yield* upsert(emailChallengesTable, [
          { ...challenge, tokenHash: hashSecret(token) },
        ]);
      },
    });
    await asyncDispatch(f.db, setChallenge({}));
    await f.publicCaller.resetPassword({ token, password });
    expect(
      await authenticateBearerToken(`Bearer ${account.token}`, f.db),
    ).toBeNull();
    const login = await f.publicCaller.login({
      email: "external@example.com",
      password,
    });
    await f.google.disconnect(
      { userId: account.userId, tokenId: login.token },
      password,
    );
    expect(await f.identity(account.userId)).toBeUndefined();
  });

  test("wrong proof, expired, cancelled, and denied flows never authenticate", async () => {
    const f = await fixture();
    const flow = await f.ready();
    await rejects(f.google.poll({ ...flow, secret: "wrong" }));
    await f.google.cancel(flow);
    await rejects(f.google.completeSignIn(flow));
    const expired = await f.ready();
    f.advance(600_001);
    await rejects(f.google.completeSignIn(expired));
    const denied = await f.google.begin(undefined, { desktop: true });
    const launch = new URL(denied.launchUrl).searchParams.get("launch")!;
    await f.google.launch(denied.id, launch, "cookie", {
      loopbackPort: 49152,
    });
    expect(
      await f.google.callback(denied.id, "cookie", undefined, true),
    ).toBeUndefined();
    expect((await f.google.poll(denied)).status).toBe("error");
    await rejects(f.google.completeSignIn(denied));
  });

  test("concurrent completion issues exactly one credential", async () => {
    const f = await fixture();
    const flow = await f.ready();
    const results = await Promise.allSettled([
      f.google.completeSignIn(flow),
      f.google.completeSignIn(flow),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
  });

  test("competing links give a Google identity exactly one owner", async () => {
    const f = await fixture();
    const first = await f.passwordAccount("first@example.com");
    const second = await f.passwordAccount("second@example.com");
    const firstSession = { userId: first.userId, tokenId: first.token };
    const secondSession = { userId: second.userId, tokenId: second.token };
    const firstFlow = await f.ready(firstSession);
    const secondFlow = await f.ready(secondSession);
    const results = await Promise.allSettled([
      f.google.completeLink(firstFlow, firstSession, password),
      f.google.completeLink(secondFlow, secondSession, password),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    const owners = [
      await f.identity(first.userId),
      await f.identity(second.userId),
    ];
    expect(owners.filter(Boolean)).toHaveLength(1);
  });

  test("disabling Google still allows an authenticated user to disconnect", async () => {
    const f = await fixture();
    const account = await f.passwordAccount();
    const session = { userId: account.userId, tokenId: account.token };
    await f.google.completeLink(await f.ready(session), session, password);
    const caller = createAppRouter({
      mainDB: f.db,
      captchaConfig: null,
    }).createCaller({
      user: { id: account.userId, email: "app@example.com" },
      tokenId: account.token,
    });
    expect((await caller.getAuthConfig()).googleEnabled).toBe(false);
    await rejects(
      caller.signIn.beginSignIn({ provider: "google" }),
      "not configured",
    );
    await caller.signIn.disconnect({ password, provider: "google" });
    expect(await f.identity(account.userId)).toBeUndefined();
  });

  test("upgrades a persisted users table created before Google support", async () => {
    const directory = mkdtempSync(join(tmpdir(), "google-upgrade-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "main.sqlite");
    const legacyUsers = defineTable("users", {
      id: v.string(),
      email: v.string(),
      password: v.string(),
      createdAt: v.string(),
      updatedAt: v.string(),
      emailVerifiedAt: v.optional(v.string()),
    })
      .index("byIds", ["id"])
      .index("byEmail", ["email"]);
    const old = await fixture(path, legacyUsers);
    const addLegacy = action({
      name: "insertOriginalUserSchema",
      args: {},
      handler: function* () {
        yield* insert(legacyUsers, [
          {
            id: "old-user",
            email: "Original@Example.com",
            password: "old-hash",
            createdAt: "old",
            updatedAt: "old",
          },
        ]);
      },
    });
    await asyncDispatch(old.db, addLegacy({}));
    const upgraded = await fixture(path);
    await asyncDispatch(upgraded.db, backfillUserEmails({}));
    expect(await upgraded.user("old-user")).toMatchObject({
      email: "Original@Example.com",
      normalizedEmail: "original@example.com",
      password: "old-hash",
    });
    const account = await upgraded.google.completeSignIn(
      await upgraded.ready(),
    );
    expect((await upgraded.user(account.userId))!.password).toBeUndefined();
  });

  test("legacy email backfill preserves case-only duplicate accounts", async () => {
    const f = await fixture();
    const oldUsers = action({
      name: "googleTestLegacyEmails",
      args: {},
      handler: function* () {
        yield* upsert(
          usersTable,
          ["Legacy@example.com", "legacy@example.com"].map((email, index) => ({
            id: `legacy-${index}`,
            email,
            password: "legacy-hash",
            createdAt: "old",
            updatedAt: "old",
          })),
        );
      },
    });
    await asyncDispatch(f.db, oldUsers({}));
    await asyncDispatch(f.db, backfillUserEmails({}));
    await asyncDispatch(f.db, backfillUserEmails({}));
    expect((await f.user("legacy-0"))!.email).toBe("Legacy@example.com");
    expect((await f.user("legacy-1"))!.normalizedEmail).toBe(
      "legacy@example.com",
    );
    f.setProfile({
      subject: "legacy-google",
      email: "LEGACY@example.com",
      emailAuthoritative: false,
    });
    await rejects(f.google.completeSignIn(await f.ready()), "already exists");
  });

  test("password login and recovery prefer exact legacy emails before normalized lookup", async () => {
    const f = await fixture();
    const account = await f.passwordAccount("Original@Example.com");
    expect(
      (await f.publicCaller.login({ email: "ORIGINAL@EXAMPLE.COM", password }))
        .userId,
    ).toBe(account.userId);
    await f.publicCaller.requestPasswordReset({
      email: "ORIGINAL@EXAMPLE.COM",
    });
    const secondHash = await Bun.password.hash("second-password");
    const addDuplicate = action({
      name: "addCaseDuplicateForLoginTest",
      args: {},
      handler: function* () {
        const user = (yield* getUserById({ id: account.userId }))!;
        yield* insert(usersTable, [
          {
            ...user,
            id: "duplicate",
            email: "original@example.com",
            password: secondHash,
          },
        ]);
      },
    });
    await asyncDispatch(f.db, addDuplicate({}));
    expect(
      (await f.publicCaller.login({ email: "Original@Example.com", password }))
        .userId,
    ).toBe(account.userId);
    expect(
      (
        await f.publicCaller.login({
          email: "original@example.com",
          password: "second-password",
        })
      ).userId,
    ).toBe("duplicate");
    await rejects(
      f.publicCaller.login({ email: "original@example.com", password }),
      "Invalid credentials",
    );
    await f.publicCaller.requestPasswordReset({
      email: "original@example.com",
    });
    const challenges = action({
      name: "readDuplicateResetChallenges",
      args: {},
      handler: function* () {
        return yield* selectFrom(emailChallengesTable, "byId").where((q) => [
          q.eq("id", `${account.userId}:passwordReset`),
          q.eq("id", "duplicate:passwordReset"),
        ]);
      },
    });
    expect(
      (await asyncDispatch(f.db, challenges({})))
        .map((row) => row.userId)
        .sort(),
    ).toEqual([account.userId, "duplicate"].sort());
  });

  test("desktop flows finish only with the code returned to the loopback listener", async () => {
    const f = await fixture();
    const account = await f.passwordAccount("target@example.com");
    const session = { userId: account.userId, tokenId: account.token };
    const server = createServer({
      appRouter: f.router,
      mainDB: f.db,
      signIn: f.providers,
      serveFrontend: false,
      logger: false,
      rateLimit: { enabled: false, backend: "memory" },
    });
    cleanup.push(() => server.close());
    const flow = await f.google.begin(session, { desktop: true });
    const url = new URL(flow.launchUrl);
    const path = url.pathname + url.search;
    for (const query of ["", "&port=80", "&port=abc"])
      expect((await server.inject({ url: path + query })).statusCode).toBe(400);
    const launch = await server.inject({ url: `${path}&port=49152` });
    expect(launch.statusCode).toBe(302);
    expect(launch.headers.location).toContain(
      "https://accounts.google.test/authorize",
    );
    expect(
      (await server.inject({ url: `${path}&port=49152` })).statusCode,
    ).toBe(400);
    const cookie = String(launch.headers["set-cookie"]).split(";")[0];
    const callback = await server.inject({
      url: `/api/auth/google/callback?state=${flow.id}&code=valid`,
      headers: { cookie },
    });
    expect(callback.statusCode).toBe(302);
    const target = new URL(callback.headers.location!);
    expect(target.origin).toBe("http://127.0.0.1:49152");
    expect(target.pathname).toBe("/google-auth");
    expect(target.searchParams.get("state")).toBe(flow.id);
    const completion = target.searchParams.get("code")!;
    expect(completion).toMatch(/^[\w-]{43}$/);
    // Whoever started the flow learns nothing without the returned code.
    for (const proof of [flow, { ...flow, completion: "x".repeat(43) }]) {
      expect(await f.google.poll(proof)).toMatchObject({
        status: "pending",
        email: null,
      });
      await rejects(f.google.completeLink(proof, session, password));
      await rejects(f.google.completeSignIn(proof));
    }
    expect(await f.google.poll({ ...flow, completion })).toMatchObject({
      status: "ready",
      email: "person@gmail.com",
    });
    await f.google.completeLink({ ...flow, completion }, session, password);
    expect((await f.identity(account.userId))!.subject).toBe("google-user-1");
  });

  test("an unreachable provider returns to the app with the reason", async () => {
    const f = await fixture();
    f.provider.authorizationUrl = () => Promise.reject(new Error("offline"));
    const server = createServer({
      appRouter: f.router,
      mainDB: f.db,
      signIn: f.providers,
      serveFrontend: false,
      logger: false,
      rateLimit: { enabled: false, backend: "memory" },
    });
    cleanup.push(() => server.close());
    const flow = await f.google.begin(undefined, { desktop: true });
    const url = new URL(flow.launchUrl);
    const launch = await server.inject({
      url: `${url.pathname}${url.search}&port=49152`,
    });
    expect(launch.headers.location).toBe(
      `http://127.0.0.1:49152/google-auth?state=${flow.id}`,
    );
    expect(await f.google.poll(flow)).toMatchObject({
      status: "error",
      error: "Could not reach Google. Please try again.",
    });
  });

  test("HTTP launch binds the browser; tRPC completes through the real server", async () => {
    const f = await fixture();
    const server = createServer({
      appRouter: f.router,
      mainDB: f.db,
      signIn: f.providers,
      serveFrontend: false,
      logger: false,
      rateLimit: { enabled: false, backend: "memory" },
    });
    cleanup.push(() => server.close());
    await server.listen({ host: "127.0.0.1", port: 0 });
    const base = server.listeningOrigin;
    const client = createTRPCClient<AppRouter>({
      links: [httpBatchLink({ url: `${base}/api/trpc` })],
    });
    const begin = await server.inject({
      method: "POST",
      url: "/api/trpc/signIn.beginSignIn",
      payload: { provider: "google" },
    });
    expect(begin.statusCode).toBe(200);
    const flow = begin.json<{
      result: { data: Awaited<ReturnType<SignInService["begin"]>> };
    }>().result.data;
    const initiatorCookie = String(begin.headers["set-cookie"]).split(";")[0];
    const launchUrl = `${base}${new URL(flow.launchUrl).pathname}${new URL(flow.launchUrl).search}`;
    expect((await fetch(launchUrl, { redirect: "manual" })).status).toBe(400);
    expect(
      (
        await fetch(launchUrl, {
          redirect: "manual",
          headers: { cookie: `wbd_auth_${flow.id}=${"x".repeat(43)}` },
        })
      ).status,
    ).toBe(400);
    const launch = await fetch(launchUrl, {
      redirect: "manual",
      headers: { cookie: initiatorCookie },
    });
    expect(launch.status).toBe(302);
    const replay = await fetch(
      `${base}${new URL(flow.launchUrl).pathname}${new URL(flow.launchUrl).search}`,
      { redirect: "manual" },
    );
    expect(replay.status).toBe(400);
    const cookie = launch.headers.get("set-cookie")!.split(";")[0];
    const callback = `${base}/api/auth/google/callback?state=${flow.id}&code=valid`;
    expect((await fetch(callback)).status).toBe(400);
    expect(
      (
        await fetch(callback, {
          headers: { cookie: `wbd_auth_${flow.id}=${"x".repeat(43)}` },
        })
      ).status,
    ).toBe(400);
    const completed = await fetch(callback, { headers: { cookie } });
    expect(completed.status).toBe(200);
    expect(await completed.text()).toContain("window.close()");
    expect((await fetch(callback, { headers: { cookie } })).status).toBe(400);
    expect(
      await client.signIn.poll.mutate({ ...flow, provider: "google" }),
    ).toMatchObject({
      status: "ready",
      email: null,
    });
    const result = await client.signIn.completeSignIn.mutate({
      ...flow,
      provider: "google",
    });
    expect(
      await authenticateBearerToken(`Bearer ${result.token}`, f.db),
    ).toMatchObject({ id: result.userId });
  });

  for (const desktop of [false, true]) {
    for (const intent of ["signin", "link"] as const) {
      for (const outcome of ["success", "denied", "failed"] as const) {
        test(`${desktop ? "desktop" : "browser"} ${intent} returns to the app after ${outcome}`, async () => {
          const f = await fixture();
          const account = intent === "link" ? await f.passwordAccount() : null;
          const flow = await f.google.begin(
            account
              ? { userId: account.userId, tokenId: account.token }
              : undefined,
            desktop ? { desktop: true } : { initiator: "browser" },
          );
          const server = createServer({
            appRouter: f.router,
            mainDB: f.db,
            signIn: f.providers,
            serveFrontend: false,
            logger: false,
            rateLimit: { enabled: false, backend: "memory" },
          });
          cleanup.push(() => server.close());
          const url = new URL(flow.launchUrl);
          const launch = await server.inject(
            desktop
              ? { url: `${url.pathname}${url.search}&port=49152` }
              : {
                  url: url.pathname + url.search,
                  headers: { cookie: `wbd_auth_${flow.id}=browser` },
                },
          );
          const cookies = [launch.headers["set-cookie"]].flat() as string[];
          const cookie = cookies.map((value) => value.split(";")[0]).join("; ");
          const query =
            outcome === "denied"
              ? "error=access_denied"
              : `code=${outcome === "success" ? "valid" : "invalid"}`;
          const callback = await server.inject({
            url: `/api/auth/google/callback?state=${flow.id}&${query}`,
            headers: { cookie },
          });
          expect(callback.headers["cache-control"]).toBe("no-store");
          expect(callback.headers["referrer-policy"]).toBe("no-referrer");
          let completion: string | undefined;
          if (desktop) {
            expect(callback.statusCode).toBe(302);
            const target = new URL(callback.headers.location!);
            expect(target.origin + target.pathname).toBe(
              "http://127.0.0.1:49152/google-auth",
            );
            expect(target.searchParams.get("state")).toBe(flow.id);
            completion = target.searchParams.get("code") ?? undefined;
            expect(Boolean(completion)).toBe(outcome === "success");
          } else {
            expect(callback.body).not.toContain("Return to the app");
            expect(callback.body).not.toContain(flow.secret);
            expect(callback.body).not.toContain("<h1>");
            expect(callback.statusCode).toBe(200);
            expect(callback.body).toContain("Return to Will Be Done</a>");
            const nonce = callback.body.match(/nonce="([\w-]+)"/)![1];
            expect(callback.headers["content-security-policy"]).toContain(
              `script-src 'nonce-${nonce}'`,
            );
            expect(callback.headers["content-security-policy"]).toContain(
              `style-src 'nonce-${nonce}'`,
            );
            expect(callback.body).toContain(`href="${config.appUrl}"`);
            expect(callback.body).toContain(`wbd-auth-${flow.id}`);
            expect(callback.body).toContain("window.close()");
          }
          expect((await f.google.poll({ ...flow, completion })).status).toBe(
            outcome === "success" ? "ready" : "error",
          );
        });
      }
    }
  }

  test("pending and ready flows survive a database reopen", async () => {
    const directory = mkdtempSync(join(tmpdir(), "google-flow-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "main.sqlite");
    const hostedConfig = { ...config, appUrl: "https://app.will-be-done.app" };
    const first = await fixture(path, usersTable, hostedConfig);
    const pending = await first.google.begin(
      undefined,
      { desktop: true },
      "https://app2.will-be-done.app",
    );
    const flow = await first.ready();
    const second = await fixture(path, usersTable, hostedConfig);
    expect((await second.google.returnTarget(pending.id)).appUrl).toBe(
      "https://app2.will-be-done.app",
    );
    expect((await second.google.poll(pending)).status).toBe("pending");
    await second.google.launch(
      pending.id,
      new URL(pending.launchUrl).searchParams.get("launch")!,
      "reopened-browser",
      { loopbackPort: 49152 },
    );
    const completion = await second.google.callback(
      pending.id,
      "reopened-browser",
      { code: "valid" },
    );
    expect((await second.google.poll({ ...pending, completion })).status).toBe(
      "ready",
    );
    expect((await second.google.poll(flow)).status).toBe("ready");
    const result = await second.google.completeSignIn(flow);
    expect((await first.identity(result.userId))!.subject).toBe(
      "google-user-1",
    );
  });

  for (const origin of [
    "https://app.will-be-done.app",
    "https://app2.will-be-done.app",
  ]) {
    for (const desktop of [false, true]) {
      for (const link of [false, true]) {
        test(`${origin} keeps ${desktop ? "desktop" : "browser"} ${link ? "linking" : "signin"} on its starting origin`, async () => {
          const f = await fixture(":memory:", usersTable, {
            ...config,
            appUrl: "https://app.will-be-done.app",
          });
          const account = link ? await f.passwordAccount() : null;
          const server = createServer({
            appRouter: f.router,
            mainDB: f.db,
            signIn: f.providers,
            serveFrontend: false,
            logger: false,
            rateLimit: { enabled: false, backend: "memory" },
          });
          cleanup.push(() => server.close());
          const begin = await server.inject({
            method: "POST",
            url: `/api/trpc/signIn.${link ? "beginLink" : "beginSignIn"}`,
            headers: {
              origin,
              ...(account ? { authorization: `Bearer ${account.token}` } : {}),
            },
            payload: { desktop, provider: "google" },
          });
          expect(begin.statusCode).toBe(200);
          const flow = begin.json<{
            result: { data: Awaited<ReturnType<SignInService["begin"]>> };
          }>().result.data;
          const launchUrl = new URL(flow.launchUrl);
          expect(launchUrl.origin).toBe(origin);
          expect((await f.google.returnTarget(flow.id)).appUrl).toBe(origin);
          const launched = await server.inject(
            desktop
              ? { url: `${launchUrl.pathname}${launchUrl.search}&port=49152` }
              : {
                  url: launchUrl.pathname + launchUrl.search,
                  headers: {
                    cookie: String(begin.headers["set-cookie"]).split(";")[0],
                  },
                },
          );
          expect(launched.statusCode).toBe(302);
          const cookies = [launched.headers["set-cookie"]].flat() as string[];
          expect(
            cookies.every(
              (cookie) =>
                cookie.includes("; Secure") && !cookie.includes("Domain="),
            ),
          ).toBe(true);
          const callback = await server.inject({
            url: `/api/auth/google/callback?state=${flow.id}&code=valid`,
            headers: {
              cookie: cookies.map((cookie) => cookie.split(";")[0]).join("; "),
            },
          });
          let proof: typeof flow & { completion?: string } = flow;
          if (desktop) {
            expect(callback.statusCode).toBe(302);
            const target = new URL(callback.headers.location!);
            expect(target.origin).toBe("http://127.0.0.1:49152");
            proof = { ...flow, completion: target.searchParams.get("code")! };
          } else {
            expect(callback.statusCode).toBe(200);
            expect(callback.body).toContain(`href="${origin}"`);
          }
          expect((await f.google.poll(proof)).status).toBe("ready");
          if (account) {
            await f.google.completeLink(
              proof,
              { userId: account.userId, tokenId: account.token },
              password,
            );
            expect((await f.identity(account.userId))!.subject).toBe(
              "google-user-1",
            );
          } else {
            const result = await f.google.completeSignIn(proof);
            expect(
              await authenticateBearerToken(`Bearer ${result.token}`, f.db),
            ).toMatchObject({ id: result.userId });
          }
        });
      }
    }
  }

  test("unrecognized origins cannot start flows or override the configured origin through proxy headers", async () => {
    const f = await fixture(":memory:", usersTable, {
      ...config,
      appUrl: "https://app.will-be-done.app",
    });
    const server = createServer({
      appRouter: f.router,
      mainDB: f.db,
      signIn: f.providers,
      serveFrontend: false,
      logger: false,
      rateLimit: { enabled: false, backend: "memory" },
    });
    cleanup.push(() => server.close());
    for (const origin of [
      "https://evil.example.com",
      "null",
      "https://app2.will-be-done.app.evil.example.com",
    ]) {
      const response = await server.inject({
        method: "POST",
        url: "/api/trpc/signIn.beginSignIn",
        headers: { origin },
        payload: { provider: "google" },
      });
      expect(response.statusCode).toBe(400);
      expect(response.headers["set-cookie"]).toBeUndefined();
    }
    const response = await server.inject({
      method: "POST",
      url: "/api/trpc/signIn.beginSignIn",
      headers: {
        host: "evil.example.com",
        "x-forwarded-host": "evil.example.com",
        "x-forwarded-proto": "https",
      },
      payload: { provider: "google" },
    });
    expect(response.statusCode).toBe(200);
    expect(
      new URL(
        response.json<{ result: { data: { launchUrl: string } } }>().result.data
          .launchUrl,
      ).origin,
    ).toBe("https://app.will-be-done.app");
  });
});

test("origin selection allows only the configured deployment or the two hosted domains", () => {
  const primary = "https://app.will-be-done.app";
  const secondary = "https://app2.will-be-done.app";
  for (const appUrl of [primary, secondary]) {
    expect(resolveGoogleAppUrl({ ...config, appUrl })).toBe(appUrl);
    expect(resolveGoogleAppUrl({ ...config, appUrl }, primary)).toBe(primary);
    expect(resolveGoogleAppUrl({ ...config, appUrl }, secondary)).toBe(
      secondary,
    );
    for (const origin of [
      "https://evil.example.com",
      "http://app2.will-be-done.app",
      `${secondary}/path`,
      `https://evil@${new URL(secondary).host}`,
      `${secondary}.evil.example.com`,
      "null",
    ]) {
      expect(() =>
        resolveGoogleAppUrl({ ...config, appUrl }, origin),
      ).toThrow();
    }
  }
  expect(resolveGoogleAppUrl(config, config.appUrl)).toBe(config.appUrl);
  expect(() => resolveGoogleAppUrl(config, secondary)).toThrow();
});

test("Google configuration is optional, complete, and restricts public URLs", () => {
  expect(parseGoogleConfig({})).toBeNull();
  expect(() => parseGoogleConfig({ WBD_GOOGLE_CLIENT_ID: "id" })).toThrow();
  for (const url of [
    "http://example.com",
    "https://example.com/path",
    "https://user:pass@example.com",
    "https://example.com?redirect=other",
  ]) {
    expect(() =>
      parseGoogleConfig({
        WBD_GOOGLE_CLIENT_ID: "id",
        WBD_GOOGLE_CLIENT_SECRET: "secret",
        WBD_GOOGLE_PUBLIC_APP_URL: url,
      }),
    ).toThrow();
  }
  expect(
    parseGoogleConfig({
      WBD_GOOGLE_CLIENT_ID: "id",
      WBD_GOOGLE_CLIENT_SECRET: "secret",
      WBD_GOOGLE_PUBLIC_APP_URL: "http://localhost:5173",
    })!.appUrl,
  ).toBe("http://localhost:5173");
});

const pocket: OidcProviderConfig = {
  id: "pocketid",
  name: "Pocket ID",
  issuer: "https://id.example.com",
  clientId: "client",
  clientSecret: "secret",
  signup: true,
  linkByEmail: false,
};
const authentik: OidcProviderConfig = {
  ...pocket,
  id: "authentik",
  name: "Authentik",
  issuer: "https://auth.example.com/application/o/wbd/",
};

describe("OIDC providers", () => {
  test("an OIDC identity is separate from Google and keyed by its issuer", async () => {
    const f = await fixture(":memory:", usersTable, config, { oidc: [pocket] });
    const service = f.providers.byId.get("pocketid")!;
    const flow = await f.ready(undefined, service);
    expect(new URL(flow.launchUrl).pathname).toBe(
      "/api/auth/oidc/pocketid/launch",
    );
    // A Google flow cannot be completed as another provider's.
    await rejects(f.google.completeSignIn(flow));
    const result = await f.publicCaller.signIn.completeSignIn({
      ...flow,
      provider: "pocketid",
    });
    expect(await f.identity(result.userId, pocket.issuer)).toMatchObject({
      subject: "google-user-1",
    });
    expect(await f.identity(result.userId)).toBeUndefined();
    await rejects(
      f.google.completeSignIn(await f.ready()),
      "Sign in with your existing method",
    );
    const caller = f.router.createCaller({
      user: { id: result.userId, email: "person@gmail.com" },
      tokenId: result.token,
    });
    expect((await caller.getAuthConfig()).providers).toEqual([
      { id: "google", kind: "google", name: "Google" },
      { id: "pocketid", kind: "oidc", name: "Pocket ID" },
    ]);
    expect((await caller.getAccount()).connections).toEqual([
      { provider: "pocketid", email: "person@gmail.com" },
    ]);
    expect(f.events.at(-1)).toMatchObject({
      name: "user_signed_up",
      properties: { auth_method: "oidc" },
    });
  });

  test("link by email needs the flag and a verified address", async () => {
    for (const [linkByEmail, emailAuthoritative, links] of [
      [false, true, false],
      [true, false, false],
      [true, true, true],
    ] as const) {
      const f = await fixture(":memory:", usersTable, config, {
        oidc: [{ ...pocket, linkByEmail }],
      });
      const account = await f.passwordAccount("person@gmail.com");
      f.setProfile({
        subject: "sub",
        email: "Person@Gmail.com",
        emailAuthoritative,
      });
      const service = f.providers.byId.get("pocketid")!;
      const signIn = service.completeSignIn(await f.ready(undefined, service));
      if (links) expect((await signIn).userId).toBe(account.userId);
      else await rejects(signIn, "already exists");
      expect(Boolean(await f.identity(account.userId, pocket.issuer))).toBe(
        links,
      );
    }
  });

  test("an unconfirmed account links by email only when the server cannot send email", async () => {
    for (const passwordLogin of [true, false])
      for (const email of [true, false]) {
        const f = await fixture(":memory:", usersTable, config, {
          oidc: [{ ...pocket, linkByEmail: true }],
          passwordLogin,
          email,
        });
        const account = await f.passwordAccount("person@gmail.com", false);
        const service = f.providers.byId.get("pocketid")!;
        const signIn = async () =>
          service.completeSignIn(await f.ready(undefined, service));
        if (email) {
          await rejects(signIn(), "its email was never confirmed");
          expect(
            await f.identity(account.userId, pocket.issuer),
          ).toBeUndefined();
          await asyncDispatch(
            f.db,
            changeUser({ id: account.userId, verified: true }),
          );
        }
        expect((await signIn()).userId).toBe(account.userId);
      }
  });

  test("sign-up can be turned off per provider", async () => {
    const f = await fixture(":memory:", usersTable, config, {
      oidc: [{ ...pocket, signup: false }],
    });
    const service = f.providers.byId.get("pocketid")!;
    await rejects(
      service.completeSignIn(await f.ready(undefined, service)),
      "does not create new accounts",
    );
    const account = await f.passwordAccount();
    const session = { userId: account.userId, tokenId: account.token };
    await service.completeLink(
      await f.ready(session, service),
      session,
      password,
    );
    expect(
      (await service.completeSignIn(await f.ready(undefined, service))).userId,
    ).toBe(account.userId);
  });

  test("one identity per issuer per account", async () => {
    const f = await fixture(":memory:", usersTable, config, { oidc: [pocket] });
    const service = f.providers.byId.get("pocketid")!;
    const account = await f.passwordAccount();
    const session = { userId: account.userId, tokenId: account.token };
    await service.completeLink(
      await f.ready(session, service),
      session,
      password,
    );
    f.setProfile({
      subject: "second",
      email: "second@example.com",
      emailAuthoritative: true,
    });
    await rejects(
      service.completeLink(await f.ready(session, service), session, password),
      "Disconnect your current Pocket ID account",
    );
  });

  test("a removed provider's identity is kept, hidden, and works when it returns", async () => {
    const directory = mkdtempSync(join(tmpdir(), "oidc-removed-"));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "main.sqlite");
    const before = await fixture(path, usersTable, config, { oidc: [pocket] });
    const service = before.providers.byId.get("pocketid")!;
    const created = await service.completeSignIn(
      await before.ready(undefined, service),
    );
    const without = await fixture(path, usersTable, config);
    const caller = without.router.createCaller({
      user: { id: created.userId, email: "person@gmail.com" },
      tokenId: created.token,
    });
    expect((await caller.getAccount()).connections).toEqual([]);
    await rejects(
      caller.signIn.disconnect({ provider: "pocketid", password }),
      "not configured",
    );
    // Back under another slug: same issuer, same account.
    const renamed = await fixture(path, usersTable, config, {
      oidc: [{ ...pocket, id: "pocket" }],
    });
    const again = renamed.providers.byId.get("pocket")!;
    expect(
      (await again.completeSignIn(await renamed.ready(undefined, again)))
        .userId,
    ).toBe(created.userId);
  });

  test("Google links on the users table move to user_identities", async () => {
    const f = await fixture();
    const legacy = action({
      name: "insertLegacyGoogleUser",
      args: {},
      handler: function* () {
        yield* insert(usersTable, [
          {
            id: "legacy",
            email: "legacy@example.com",
            normalizedEmail: "legacy@example.com",
            googleSubject: "google-user-1",
            googleEmail: "legacy@gmail.com",
            createdAt: "old",
            updatedAt: "old",
          },
        ]);
      },
    });
    await asyncDispatch(f.db, legacy({}));
    expect(await asyncDispatch(f.db, migrateGoogleIdentities({}))).toBeNull();
    await asyncDispatch(f.db, migrateGoogleIdentities({}));
    const user = (await f.user("legacy"))!;
    expect(user.googleSubject).toBeUndefined();
    expect(user.googleEmail).toBeUndefined();
    expect(await f.identity("legacy")).toMatchObject({
      subject: "google-user-1",
      email: "legacy@gmail.com",
    });
    expect((await f.google.completeSignIn(await f.ready())).userId).toBe(
      "legacy",
    );
  });
});

test("web builds cached before signIn replaced google keep working", async () => {
  const f = await fixture();
  const google = f.publicCaller.google;
  await google.cancel(await google.beginSignIn({ desktop: true }));
  const flow = await f.ready();
  expect((await google.poll(flow)).status).toBe("ready");
  const { userId, token } = await google.completeSignIn(flow);
  const session = { userId, tokenId: token! };
  await asyncDispatch(
    f.db,
    setConfirmationPassword({
      ...session,
      hashedPassword: await Bun.password.hash(password),
      now: Date.now(),
    }),
  );
  const caller = f.router.createCaller({
    user: { id: userId, email: "person@gmail.com" },
    tokenId: token!,
  });
  expect(await caller.getAuthConfig()).toMatchObject({ googleEnabled: true });
  expect((await caller.getAccount()).googleEmail).toBe("person@gmail.com");
  await caller.google.disconnect({ password });
  expect((await caller.getAccount()).googleEmail).toBeNull();
  await caller.google.cancel(await caller.google.beginLink({ desktop: true }));
  await caller.google.completeLink({ ...(await f.ready(session)), password });
  expect((await caller.getAccount()).googleEmail).toBe("person@gmail.com");
});

describe("servers without password sign-in", () => {
  async function passwordFree() {
    const f = await fixture(":memory:", usersTable, config, {
      passwordLogin: false,
      oidc: [pocket, authentik],
    });
    const pocketService = f.providers.byId.get("pocketid")!;
    const authentikService = f.providers.byId.get("authentik")!;
    const created = await pocketService.completeSignIn(
      await f.ready(undefined, pocketService),
    );
    const session = { userId: created.userId, tokenId: created.token };
    const caller = f.router.createCaller({
      user: { id: created.userId, email: "person@gmail.com" },
      tokenId: created.token,
    });
    return { f, pocketService, authentikService, session, caller };
  }

  test("password sign-in, sign-up and reset are refused", async () => {
    const { f } = await passwordFree();
    const refused = "signs in only through its sign-in providers";
    await rejects(
      f.publicCaller.register({ email: "new@example.com", password }),
      refused,
    );
    await rejects(
      f.publicCaller.login({ email: "person@gmail.com", password }),
      refused,
    );
    await rejects(
      f.publicCaller.requestPasswordReset({ email: "person@gmail.com" }),
      refused,
    );
    await rejects(
      f.publicCaller.resetPassword({ token: "token", password }),
      refused,
    );
    expect((await f.publicCaller.getAuthConfig()).passwordLogin).toBe(false);
  });

  test("an existing account links by verified email only", async () => {
    const { f, authentikService } = await passwordFree();
    const account = await f.passwordAccount("old@example.com");
    f.setProfile({
      subject: "old",
      email: "old@example.com",
      emailAuthoritative: false,
    });
    await rejects(
      authentikService.completeSignIn(
        await f.ready(undefined, authentikService),
      ),
      "did not confirm the address",
    );
    f.setProfile({
      subject: "old",
      email: "old@example.com",
      emailAuthoritative: true,
    });
    expect(
      (
        await authentikService.completeSignIn(
          await f.ready(undefined, authentikService),
        )
      ).userId,
    ).toBe(account.userId);
  });

  test("connecting needs a password, which a passwordless user sets once", async () => {
    const { f, authentikService, session, caller } = await passwordFree();
    f.setProfile({
      subject: "authentik-user",
      email: "person@gmail.com",
      emailAuthoritative: true,
    });
    await rejects(
      authentikService.completeLink(
        await f.ready(session, authentikService),
        session,
        password,
      ),
      "Set a password in Account settings first",
    );
    // The session can be revoked while the password is being hashed.
    await rejects(
      f.router
        .createCaller({
          user: { id: session.userId, email: "person@gmail.com" },
          tokenId: "revoked",
        })
        .setConfirmationPassword({ password: "revoked-password" }),
      "UNAUTHORIZED",
    );
    await caller.setConfirmationPassword({ password });
    await rejects(
      caller.setConfirmationPassword({ password: "another-password" }),
      "already has a password",
    );
    await rejects(
      authentikService.completeLink(
        await f.ready(session, authentikService),
        session,
        "wrong-password",
      ),
      "Incorrect password",
    );
    await authentikService.completeLink(
      await f.ready(session, authentikService),
      session,
      password,
    );
    expect(
      (await caller.getAccount()).connections.map((row) => row.provider),
    ).toEqual(["pocketid", "authentik"]);
  });

  test("disconnecting needs the password and another configured provider", async () => {
    const { f, authentikService, session, caller } = await passwordFree();
    await caller.setConfirmationPassword({ password });
    await rejects(
      caller.signIn.disconnect({ provider: "pocketid", password }),
      "Connect another sign-in provider",
    );
    f.setProfile({
      subject: "authentik-user",
      email: "person@gmail.com",
      emailAuthoritative: true,
    });
    await authentikService.completeLink(
      await f.ready(session, authentikService),
      session,
      password,
    );
    await rejects(
      caller.signIn.disconnect({
        provider: "pocketid",
        password: "wrong-password",
      }),
      "Incorrect password",
    );
    // The email is unconfirmed, which only servers with passwords require.
    await caller.signIn.disconnect({ provider: "pocketid", password });
    expect(await f.identity(session.userId, pocket.issuer)).toBeUndefined();
    expect(await f.identity(session.userId, authentik.issuer)).toBeDefined();
  });

  test("with password login on, setting a password goes through email", async () => {
    const f = await fixture();
    const account = await f.google.completeSignIn(await f.ready());
    const caller = f.router.createCaller({
      user: { id: account.userId, email: "person@gmail.com" },
      tokenId: account.token,
    });
    await rejects(
      caller.setConfirmationPassword({ password }),
      "emailed password setup link",
    );
  });
});

test("OIDC configuration lists providers, requires each one's keys, and guards password-free servers", () => {
  const env = {
    WBD_OIDC_PROVIDERS: "pocketid, authentik",
    WBD_OIDC_PUBLIC_APP_URL: "https://todo.example.com",
    WBD_OIDC_POCKETID_ISSUER: "https://id.example.com",
    WBD_OIDC_POCKETID_CLIENT_ID: "pocket-client",
    WBD_OIDC_POCKETID_CLIENT_SECRET: "pocket-secret",
    WBD_OIDC_POCKETID_NAME: "Pocket ID",
    WBD_OIDC_AUTHENTIK_ISSUER: "https://auth.example.com/application/o/wbd/",
    WBD_OIDC_AUTHENTIK_CLIENT_ID: "authentik-client",
    WBD_OIDC_AUTHENTIK_CLIENT_SECRET: "authentik-secret",
    WBD_OIDC_AUTHENTIK_SIGNUP: "false",
    WBD_OIDC_AUTHENTIK_LINK_BY_EMAIL: "true",
  };
  expect(parseSignInConfig(env, false)).toEqual({
    appUrl: "https://todo.example.com",
    passwordLogin: true,
    providers: [
      {
        id: "pocketid",
        name: "Pocket ID",
        issuer: "https://id.example.com",
        clientId: "pocket-client",
        clientSecret: "pocket-secret",
        signup: true,
        linkByEmail: false,
      },
      {
        id: "authentik",
        name: "authentik",
        issuer: "https://auth.example.com/application/o/wbd/",
        clientId: "authentik-client",
        clientSecret: "authentik-secret",
        signup: false,
        linkByEmail: true,
      },
    ],
  });
  expect(parseSignInConfig({}, false)).toEqual({
    appUrl: null,
    passwordLogin: true,
    providers: [],
  });
  for (const [changes, message] of [
    [
      { WBD_OIDC_POCKETID_CLIENT_SECRET: "" },
      "WBD_OIDC_POCKETID_CLIENT_SECRET",
    ],
    [{ WBD_OIDC_PUBLIC_APP_URL: "" }, "WBD_OIDC_PUBLIC_APP_URL"],
    [{ WBD_OIDC_PROVIDERS: "Pocket-ID" }, "lowercase"],
    [{ WBD_OIDC_PROVIDERS: "google" }, "lowercase"],
    [{ WBD_OIDC_PROVIDERS: "pocketid,pocketid" }, "twice"],
    [{ WBD_OIDC_POCKETID_ISSUER: "http://id.example.com" }, "HTTPS"],
    [{ WBD_OIDC_POCKETID_SIGNUP: "yes" }, "true or false"],
  ] as const) {
    expect(() => parseSignInConfig({ ...env, ...changes }, false)).toThrow(
      message,
    );
  }
  expect(
    parseSignInConfig(
      { ...env, WBD_OIDC_POCKETID_ISSUER: "http://localhost:1411" },
      false,
    ).providers[0]!.issuer,
  ).toBe("http://localhost:1411");
  expect(() =>
    parseSignInConfig({ WBD_PASSWORD_LOGIN: "false" }, false),
  ).toThrow("needs Google or an OIDC provider");
  expect(
    parseSignInConfig({ WBD_PASSWORD_LOGIN: "false" }, true).passwordLogin,
  ).toBe(false);
});
