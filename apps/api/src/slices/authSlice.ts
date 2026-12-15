import {
  deleteRows,
  insert,
  selectFrom,
  upsert,
  v,
} from "@will-be-done/hyperdb";
import { action, selector } from "../builders";
import { TRPCError } from "@trpc/server";
import { uuidv7 } from "uuidv7";
import { tokensTable, usersTable, type Token, type User } from "./tables";

export { usersTable, tokensTable, type User, type Token } from "./tables";

export const getUserByEmail = selector({
  name: "getUserByEmail",
  args: { email: v.string() },
  handler: function* getUserByEmail({ email }) {
    const users = yield* selectFrom(usersTable, "byEmail")
      .where((q) => q.eq("email", email))
      .limit(1);
    return users[0] as User | undefined;
  },
});

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export const getUserByNormalizedEmail = selector({
  name: "getUserByNormalizedEmail",
  args: { email: v.string() },
  handler: function* ({ email }) {
    return yield* selectFrom(usersTable, "byNormalizedEmail")
      .where((q) => q.eq("normalizedEmail", normalizeEmail(email)))
      .first();
  },
});

// Preserve legacy email spellings and accounts, including case-only duplicates.
export const backfillUserEmails = action({
  name: "backfillUserEmails",
  args: { after: v.optional(v.string()) },
  handler: function* ({ after }) {
    const rows = yield* selectFrom(usersTable, "byIds")
      .where((q) => (after === undefined ? q.gte("id", "") : q.gt("id", after)))
      .limit(500);
    const changed = rows.filter(
      (row) => row.normalizedEmail !== normalizeEmail(row.email),
    );
    if (changed.length)
      yield* upsert(
        usersTable,
        changed.map((row) => ({
          ...row,
          normalizedEmail: normalizeEmail(row.email),
        })),
      );
    return rows.length === 500 ? rows[rows.length - 1]!.id : null;
  },
});

export const getUserById = selector({
  name: "getUserById",
  args: { id: v.string() },
  handler: function* getUserById({ id }) {
    const users = yield* selectFrom(usersTable, "byId")
      .where((q) => q.eq("id", id))
      .limit(1);
    return users[0] as User | undefined;
  },
});

export const getTokenById = selector({
  name: "getTokenById",
  args: { id: v.string() },
  handler: function* getTokenById({ id }) {
    const tokens = yield* selectFrom(tokensTable, "byId")
      .where((q) => q.eq("id", id))
      .limit(1);
    return tokens[0] as Token | undefined;
  },
});

export const getTokensByUserId = selector({
  name: "getTokensByUserId",
  args: { userId: v.string() },
  handler: function* getTokensByUserId({ userId }) {
    const tokens = yield* selectFrom(tokensTable, "byUserId").where((q) =>
      q.eq("userId", userId),
    );

    return [...tokens].sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
    );
  },
});

export const register = action({
  name: "register",
  args: { email: v.string(), hashedPassword: v.string() },
  handler: function* register({ email, hashedPassword }) {
    const existing = yield* getUserByNormalizedEmail({ email });
    if (existing) {
      throw new Error("User already exists");
    }

    const userId = uuidv7();
    const now = new Date().toISOString();
    const user: User = {
      id: userId,
      email,
      normalizedEmail: normalizeEmail(email),
      password: hashedPassword,
      createdAt: now,
      updatedAt: now,
    };

    yield* insert(usersTable, [user]);

    const tokenId = uuidv7();
    const token: Token = {
      id: tokenId,
      userId,
      createdAt: now,
    };

    yield* insert(tokensTable, [token]);

    return { userId, token: tokenId };
  },
});

export const generateToken = action({
  name: "generateToken",
  args: {
    userId: v.string(),
    expectedPassword: v.optional(v.string()),
    authorizedByToken: v.optional(v.string()),
  },
  handler: function* generateToken({
    userId,
    expectedPassword,
    authorizedByToken,
  }) {
    if (authorizedByToken !== undefined) {
      const authorizingToken = yield* getTokenById({ id: authorizedByToken });
      if (!authorizingToken || authorizingToken.userId !== userId)
        throw new TRPCError({ code: "UNAUTHORIZED" });
    }
    if (expectedPassword !== undefined) {
      const user = yield* getUserById({ id: userId });
      if (!user || user.password !== expectedPassword)
        throw new Error("Invalid credentials");
    }
    const tokenId = uuidv7();
    const token: Token = {
      id: tokenId,
      userId,
      createdAt: new Date().toISOString(),
    };

    yield* insert(tokensTable, [token]);

    return { userId, token: tokenId, createdAt: token.createdAt };
  },
});

// Every authenticated request validates its token, so usage is recorded
// coarsely to keep the request path from writing to the main database.
const TOKEN_USAGE_WRITE_INTERVAL_MS = 5 * 60 * 1000;

export const validateToken = action({
  name: "validateToken",
  args: {
    tokenId: v.string(),
    usedAt: v.string(),
    ip: v.optional(v.string()),
    userAgent: v.optional(v.string()),
  },
  handler: function* validateToken({ tokenId, usedAt, ip, userAgent }) {
    const token = yield* getTokenById({ id: tokenId });
    if (!token) return null;

    const user = yield* getUserById({ id: token.userId });
    if (!user) return null;

    const usageIsFresh =
      token.lastUsedAt !== undefined &&
      Date.parse(usedAt) - Date.parse(token.lastUsedAt) <
        TOKEN_USAGE_WRITE_INTERVAL_MS &&
      (ip === undefined || ip === token.lastUsedIp) &&
      (userAgent === undefined || userAgent === token.lastUsedUserAgent);
    if (!usageIsFresh) {
      yield* upsert(tokensTable, [
        {
          id: token.id,
          userId: token.userId,
          createdAt: token.createdAt,
          lastUsedAt: usedAt,
          ...(ip !== undefined ? { lastUsedIp: ip } : {}),
          ...(userAgent !== undefined ? { lastUsedUserAgent: userAgent } : {}),
          ...(token.agentId !== undefined ? { agentId: token.agentId } : {}),
        },
      ]);
    }

    return { user, agentId: token.agentId };
  },
});

export const revokeToken = action({
  name: "revokeToken",
  args: { tokenId: v.string(), userId: v.string() },
  handler: function* revokeToken({ tokenId, userId }) {
    const token = yield* getTokenById({ id: tokenId });
    if (!token || token.userId !== userId) {
      return false;
    }

    yield* deleteRows(tokensTable, [tokenId]);
    return true;
  },
});

export const revokeAllUserTokens = action({
  name: "revokeAllUserTokens",
  args: { userId: v.string() },
  handler: function* revokeAllUserTokens({ userId }) {
    const tokens = yield* selectFrom(tokensTable, "byUserId").where((q) =>
      q.eq("userId", userId),
    );
    const tokenIds = tokens.map((t) => t.id);
    if (tokenIds.length > 0) {
      yield* deleteRows(tokensTable, tokenIds);
    }
  },
});
