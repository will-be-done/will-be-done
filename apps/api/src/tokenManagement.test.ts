import { describe, expect, spyOn, test } from "bun:test";
import { DB, execSync, syncDispatch } from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { TRPCError } from "@trpc/server";
import { createAppRouter } from "./appRouter";
import * as databases from "./db/db";
import { createServer } from "./server";
import { authenticateBearerToken } from "./services/authentication";
import {
  getTokenById,
  register,
  revokeAllUserTokens,
  tokensTable,
  usersTable,
} from "./slices/authSlice";
import { agentsTable } from "./slices/tables";
import { agentById } from "./slices/agentsSlice";

function setUp() {
  const mainDB = new DB(new BptreeInmemDriver());
  execSync(mainDB.loadTables([usersTable, tokensTable, agentsTable]));

  const first = syncDispatch(
    mainDB,
    register({ email: "first@example.com", hashedPassword: "hashed" }),
  );
  const second = syncDispatch(
    mainDB,
    register({ email: "second@example.com", hashedPassword: "hashed" }),
  );
  const appRouter = createAppRouter({ mainDB, captchaConfig: null });

  return {
    mainDB,
    first,
    firstCaller: appRouter.createCaller({
      user: { id: first.userId, email: "first@example.com" },
    }),
    secondCaller: appRouter.createCaller({
      user: { id: second.userId, email: "second@example.com" },
    }),
  };
}

describe("token management", () => {
  test("lists, creates, and deletes the authenticated user's tokens", async () => {
    const { first, firstCaller } = setUp();

    expect(await firstCaller.listTokens()).toEqual([
      expect.objectContaining({ id: first.token }),
    ]);

    const created = await firstCaller.createToken();
    expect(created).toEqual({
      id: expect.any(String),
      createdAt: expect.any(String),
    });
    expect((await firstCaller.listTokens()).map((token) => token.id)).toEqual(
      expect.arrayContaining([first.token, created.id]),
    );

    expect(await firstCaller.deleteToken({ tokenId: created.id })).toEqual({
      success: true,
    });
    expect(await firstCaller.listTokens()).toEqual([
      expect.objectContaining({ id: first.token }),
    ]);
  });

  test("connects an assistant with its own token and disconnects it", async () => {
    const { mainDB, first, firstCaller, secondCaller } = setUp();

    const agent = await firstCaller.createAgent({ name: " Claude " });
    expect(agent.name).toBe("Claude");
    // Its token is listed with the assistant, not with API tokens.
    expect((await firstCaller.listTokens()).map((token) => token.id)).toEqual([
      first.token,
    ]);

    // Recording usage must keep the token tied to its agent.
    for (const usedAt of [
      "2026-07-26T12:00:00.000Z",
      "2026-07-26T12:10:00.000Z",
    ]) {
      expect(
        await authenticateBearerToken(`Bearer ${agent.token}`, mainDB, {
          usedAt,
        }),
      ).toEqual({
        id: first.userId,
        email: "first@example.com",
        agentId: agent.id,
      });
    }
    expect(await firstCaller.listAgents()).toEqual([
      {
        id: agent.id,
        name: "Claude",
        createdAt: agent.createdAt,
        lastUsedAt: "2026-07-26T12:10:00.000Z",
      },
    ]);

    // eslint-disable-next-line @typescript-eslint/await-thenable -- Bun's rejects matchers are thenable at runtime.
    await expect(
      secondCaller.deleteAgent({ agentId: agent.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await firstCaller.deleteAgent({ agentId: agent.id })).toEqual({
      success: true,
    });
    expect(await firstCaller.listAgents()).toEqual([]);
    expect(
      await authenticateBearerToken(`Bearer ${agent.token}`, mainDB),
    ).toBeNull();
    // The row stays so what the agent created keeps its name.
    expect(syncDispatch(mainDB, agentById({ id: agent.id }))).toMatchObject({
      name: "Claude",
      deletedAt: expect.any(String),
    });

    // A password reset revokes every token; the assistant is no longer listed.
    await firstCaller.createAgent({ name: "Cursor" });
    syncDispatch(mainDB, revokeAllUserTokens({ userId: first.userId }));
    expect(await firstCaller.listAgents()).toEqual([]);
  });

  test("does not allow deleting another user's token", async () => {
    const { first, firstCaller, secondCaller } = setUp();

    try {
      await secondCaller.deleteToken({ tokenId: first.token });
      throw new Error("Expected deletion to be rejected");
    } catch (error) {
      expect(error).toBeInstanceOf(TRPCError);
      expect(error).toMatchObject({ code: "NOT_FOUND" });
    }

    expect(await firstCaller.listTokens()).toEqual([
      expect.objectContaining({ id: first.token }),
    ]);
  });

  test("records and lists usage metadata when a token authenticates", async () => {
    const mainDB = new DB(new BptreeInmemDriver());
    execSync(mainDB.loadTables([usersTable, tokensTable]));
    const registered = syncDispatch(
      mainDB,
      register({ email: "usage@example.com", hashedPassword: "hashed" }),
    );

    expect(
      await authenticateBearerToken(`Bearer ${registered.token}`, mainDB, {
        usedAt: "2026-07-26T12:00:00.000Z",
        ip: "203.0.113.10",
        userAgent: "WillBeDoneTest/1.0",
      }),
    ).toMatchObject({ id: registered.userId });
    expect(
      syncDispatch(mainDB, getTokenById({ id: registered.token })),
    ).toMatchObject({
      lastUsedAt: "2026-07-26T12:00:00.000Z",
      lastUsedIp: "203.0.113.10",
      lastUsedUserAgent: "WillBeDoneTest/1.0",
    });

    const caller = createAppRouter({
      mainDB,
      captchaConfig: null,
    }).createCaller({
      user: { id: registered.userId, email: "usage@example.com" },
    });
    expect(await caller.listTokens()).toEqual([
      expect.objectContaining({
        id: registered.token,
        lastUsedAt: "2026-07-26T12:00:00.000Z",
        lastUsedIp: "203.0.113.10",
        lastUsedUserAgent: "WillBeDoneTest/1.0",
      }),
    ]);

    const usageAt = async (usedAt: string) => {
      await authenticateBearerToken(`Bearer ${registered.token}`, mainDB, {
        usedAt,
        ip: "203.0.113.10",
        userAgent: "WillBeDoneTest/1.0",
      });
      return syncDispatch(mainDB, getTokenById({ id: registered.token }))
        ?.lastUsedAt;
    };
    expect(await usageAt("2026-07-26T12:04:59.000Z")).toBe(
      "2026-07-26T12:00:00.000Z",
    );
    expect(await usageAt("2026-07-26T12:05:00.000Z")).toBe(
      "2026-07-26T12:05:00.000Z",
    );
    await authenticateBearerToken(`Bearer ${registered.token}`, mainDB, {
      usedAt: "2026-07-26T12:05:01.000Z",
      ip: "203.0.113.10",
      userAgent: "WillBeDoneTest/2.0",
    });
    expect(
      syncDispatch(mainDB, getTokenById({ id: registered.token })),
    ).toMatchObject({
      lastUsedAt: "2026-07-26T12:05:01.000Z",
      lastUsedUserAgent: "WillBeDoneTest/2.0",
    });
  });

  test("records the client IP only through a trusted reverse proxy", async () => {
    const mainDB = new DB(new BptreeInmemDriver());
    execSync(mainDB.loadTables([usersTable, tokensTable]));
    const registered = syncDispatch(
      mainDB,
      register({ email: "proxy@example.com", hashedPassword: "hashed" }),
    );
    const getMainDbSpy = spyOn(databases, "getMainHyperDB").mockImplementation(
      async () => mainDB,
    );
    const server = createServer({
      appRouter: createAppRouter({ mainDB, captchaConfig: null }),
      logger: false,
      serveFrontend: false,
    });

    try {
      await server.ready();
      const trustedProxyResponse = await server.inject({
        method: "GET",
        url: "/api/trpc/listTokens",
        remoteAddress: "10.0.0.9",
        headers: {
          authorization: `Bearer ${registered.token}`,
          "x-forwarded-for": "203.0.113.77",
        },
      });
      expect(trustedProxyResponse.statusCode).toBe(200);
      expect(
        syncDispatch(mainDB, getTokenById({ id: registered.token })),
      ).toMatchObject({ lastUsedIp: "203.0.113.77" });

      const untrustedPeerResponse = await server.inject({
        method: "GET",
        url: "/api/trpc/listTokens",
        remoteAddress: "198.51.100.8",
        headers: {
          authorization: `Bearer ${registered.token}`,
          "x-forwarded-for": "192.0.2.25",
        },
      });
      expect(untrustedPeerResponse.statusCode).toBe(200);
      expect(
        syncDispatch(mainDB, getTokenById({ id: registered.token })),
      ).toMatchObject({ lastUsedIp: "198.51.100.8" });
    } finally {
      await server.close();
      getMainDbSpy.mockRestore();
    }
  });
});
