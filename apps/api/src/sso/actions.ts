import { createHash } from "node:crypto";
import {
  deleteRows,
  insert,
  selectFrom,
  upsert,
  v,
} from "@will-be-done/hyperdb";
import { TRPCError } from "@trpc/server";
import { uuidv7 } from "uuidv7";
import { action, selector } from "../builders";
import {
  generateToken,
  getTokenById,
  getUserById,
  getUserByNormalizedEmail,
  normalizeEmail,
} from "../slices/authSlice";
import { usersTable, type User } from "../slices/tables";
import { enqueueProviderAccountEmail } from "../email/actions";
import type { EmailTemplateConfig } from "../email/config";
import {
  googleIssuer,
  identityId,
  signInFlowsTable,
  userIdentitiesTable,
  type SignInFlow,
  type SignInProfile,
} from "./tables";

export const hashSecret = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const flowError = () =>
  new TRPCError({
    code: "BAD_REQUEST",
    message:
      "This sign-in has expired or is no longer valid. Please try again.",
  });
export const findFlow = selector({
  name: "findSignInFlow",
  args: { id: v.string() },
  handler: function* ({ id }) {
    return yield* selectFrom(signInFlowsTable, "byId")
      .where((q) => q.eq("id", id))
      .first();
  },
});

export function* requireFlow(id: string, now: number, secret?: string) {
  const flow = yield* findFlow({ id });
  if (
    !flow ||
    flow.expiresAt <= now ||
    (secret !== undefined && hashSecret(secret) !== flow.secretHash)
  )
    throw flowError();
  return flow;
}

export const insertFlow = action({
  name: "insertSignInFlow",
  args: { flow: v.pass<SignInFlow>(), now: v.number() },
  handler: function* ({ flow, now }) {
    const expired = yield* selectFrom(signInFlowsTable, "byExpiresAt")
      .where((q) => q.lte("expiresAt", now))
      .limit(100);
    if (expired.length)
      yield* deleteRows(
        signInFlowsTable,
        expired.map((row) => row.id),
      );
    yield* insert(signInFlowsTable, [flow]);
  },
});

export const readLaunch = selector({
  name: "readSignInLaunch",
  args: { id: v.string(), launch: v.string(), now: v.number() },
  handler: function* ({ id, launch, now }) {
    const flow = yield* requireFlow(id, now);
    if (flow.status !== "pending" || flow.launchHash !== hashSecret(launch))
      throw flowError();
    return flow;
  },
});

export const launchFlow = action({
  name: "launchSignInFlow",
  args: {
    id: v.string(),
    launch: v.string(),
    cookie: v.string(),
    initiator: v.optional(v.string()),
    loopbackPort: v.optional(v.number()),
    now: v.number(),
  },
  handler: function* ({ id, launch, cookie, initiator, loopbackPort, now }) {
    const flow = yield* readLaunch({ id, launch, now });
    if (
      flow.initiatorHash
        ? !initiator || flow.initiatorHash !== hashSecret(initiator)
        : loopbackPort === undefined
    )
      throw flowError();
    const { launchHash: _launch, initiatorHash: _initiator, ...rest } = flow;
    yield* upsert(signInFlowsTable, [
      {
        ...rest,
        cookieHash: hashSecret(cookie),
        status: "launched",
        ...(flow.initiatorHash ? {} : { loopbackPort }),
      },
    ]);
    return flow;
  },
});

export const claimCallback = action({
  name: "claimSignInCallback",
  args: { id: v.string(), cookie: v.string(), now: v.number() },
  handler: function* ({ id, cookie, now }) {
    const flow = yield* requireFlow(id, now);
    if (flow.status !== "launched" || flow.cookieHash !== hashSecret(cookie))
      throw flowError();
    yield* upsert(signInFlowsTable, [{ ...flow, status: "exchanging" }]);
    return flow;
  },
});

export const finishCallback = action({
  name: "finishSignInCallback",
  args: {
    id: v.string(),
    now: v.number(),
    profile: v.optional(v.pass<SignInProfile>()),
    completion: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: function* ({ id, now, profile, completion, error }) {
    const flow = yield* requireFlow(id, now);
    if (flow.status !== "exchanging") throw flowError();
    const {
      pkceVerifier: _pkce,
      nonce: _nonce,
      cookieHash: _cookie,
      ...rest
    } = flow;
    yield* upsert(signInFlowsTable, [
      {
        ...rest,
        status: profile ? "ready" : "error",
        ...(profile
          ? {
              subject: profile.subject,
              email: profile.email,
              emailAuthoritative: profile.emailAuthoritative,
              ...(completion ? { completionHash: hashSecret(completion) } : {}),
            }
          : { error: error ?? "Sign-in failed. Please try again." }),
      },
    ]);
  },
});

// Desktop flows finish only with the code the provider callback sent to the
// loopback address of the machine that completed sign-in. Whoever started the
// flow cannot see its result without that code.
const completed = (flow: SignInFlow, completion?: string) =>
  flow.loopbackPort === undefined ||
  (!!completion &&
    !!flow.completionHash &&
    flow.completionHash === hashSecret(completion));

export const readFlowStatus = selector({
  name: "readSignInFlowStatus",
  args: {
    id: v.string(),
    secret: v.string(),
    completion: v.optional(v.string()),
    now: v.number(),
  },
  handler: function* ({ id, secret, completion, now }) {
    const flow = yield* requireFlow(id, now, secret);
    const ready = flow.status === "ready" && completed(flow, completion);
    return {
      status: ready
        ? ("ready" as const)
        : flow.status === "error"
          ? ("error" as const)
          : ("pending" as const),
      email: ready && flow.intent === "link" ? (flow.email ?? null) : null,
      error: flow.error ?? null,
    };
  },
});

export const cancelFlow = action({
  name: "cancelSignInFlow",
  args: { id: v.string(), secret: v.string() },
  handler: function* ({ id, secret }) {
    const flow = yield* findFlow({ id });
    if (flow?.secretHash === hashSecret(secret))
      yield* deleteRows(signInFlowsTable, [id]);
    return { success: true as const };
  },
});

export interface ProviderPolicy {
  issuer: string;
  name: string;
  signup: boolean;
  linkByEmail: boolean;
}

export const identitiesOfUser = selector({
  name: "identitiesOfUser",
  args: { userId: v.string() },
  handler: function* ({ userId }) {
    return yield* selectFrom(userIdentitiesTable, "byUserIssuer").where((q) =>
      q.eq("userId", userId),
    );
  },
});

function* identityOf(userId: string, issuer: string) {
  return yield* selectFrom(userIdentitiesTable, "byUserIssuer")
    .where((q) => q.eq("userId", userId).eq("issuer", issuer))
    .first();
}

function* addIdentity(
  user: User,
  flow: SignInFlow,
  issuer: string,
  createdAt: string,
) {
  const current = yield* identityOf(user.id, issuer);
  if (current && current.subject !== flow.subject) return false;
  if (!current)
    yield* insert(userIdentitiesTable, [
      {
        id: identityId(issuer, flow.subject!),
        userId: user.id,
        issuer,
        subject: flow.subject!,
        email: flow.email!,
        createdAt,
      },
    ]);
  return true;
}

export const completeSignInFlow = action({
  name: "completeSignInFlow",
  args: {
    id: v.string(),
    secret: v.string(),
    completion: v.optional(v.string()),
    now: v.number(),
    intent: v.union(v.literal("signin"), v.literal("link")),
    providerId: v.string(),
    policy: v.pass<ProviderPolicy>(),
    passwordLogin: v.boolean(),
    userId: v.optional(v.string()),
    tokenId: v.optional(v.string()),
    expectedPassword: v.optional(v.string()),
    emailConfig: v.optional(v.pass<EmailTemplateConfig>()),
  },
  handler: function* ({
    id,
    secret,
    completion,
    now,
    intent,
    providerId,
    policy,
    passwordLogin,
    userId,
    tokenId,
    expectedPassword,
    emailConfig,
  }) {
    const flow = yield* requireFlow(id, now, secret);
    if (
      flow.status !== "ready" ||
      !completed(flow, completion) ||
      flow.intent !== intent ||
      flow.providerId !== providerId ||
      !flow.subject ||
      !flow.email
    )
      throw flowError();
    const { issuer, name } = policy;
    const owned = yield* selectFrom(userIdentitiesTable, "byId")
      .where((q) => q.eq("id", identityId(issuer, flow.subject!)))
      .first();
    const timestamp = new Date(now).toISOString();
    const otherAccount = () =>
      new TRPCError({
        code: "CONFLICT",
        message: `Disconnect your current ${name} account before connecting another.`,
      });
    let user: User;
    let created = false;
    if (intent === "link") {
      const current = userId ? yield* getUserById({ id: userId }) : undefined;
      const session = tokenId
        ? yield* getTokenById({ id: tokenId })
        : undefined;
      if (
        !current ||
        flow.userId !== userId ||
        flow.tokenId !== tokenId ||
        session?.userId !== userId
      )
        throw new TRPCError({ code: "UNAUTHORIZED" });
      if (!expectedPassword || current.password !== expectedPassword)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Confirm your current password to connect ${name}.`,
        });
      if (owned && owned.userId !== userId)
        throw new TRPCError({
          code: "CONFLICT",
          message: `This ${name} account is already connected to another user.`,
        });
      if (!(yield* addIdentity(current, flow, issuer, timestamp)))
        throw otherAccount();
      user = current;
    } else if (owned) {
      const owner = yield* getUserById({ id: owned.userId });
      if (!owner) throw flowError();
      user = owner;
    } else {
      const match = yield* getUserByNormalizedEmail({ email: flow.email });
      if (match) {
        // Linking by email trusts the IdP's word that this person owns it.
        if (!flow.emailAuthoritative || (passwordLogin && !policy.linkByEmail))
          throw new TRPCError({
            code: "CONFLICT",
            message: passwordLogin
              ? `An account with this email already exists. Sign in with your existing method, then connect ${name} in Account settings.`
              : `An account with this email already exists, and ${name} did not confirm the address. Ask your administrator to connect it.`,
          });
        // Someone else may have registered this address. Without email delivery
        // nobody can confirm one, so those servers link anyway.
        if (emailConfig && !match.emailVerifiedAt)
          throw new TRPCError({
            code: "CONFLICT",
            message: passwordLogin
              ? "An account with this email already exists, but its email was never confirmed. Sign in with your existing method, confirm the email in Account settings, then try again."
              : "An account with this email already exists, but its email was never confirmed. Confirm it in Account settings on a device where you are still signed in, then try again.",
          });
        if (!(yield* addIdentity(match, flow, issuer, timestamp)))
          throw otherAccount();
        user = match;
      } else {
        if (!policy.signup)
          throw new TRPCError({
            code: "FORBIDDEN",
            message: `This server does not create new accounts through ${name}.`,
          });
        user = {
          id: uuidv7(),
          email: normalizeEmail(flow.email),
          normalizedEmail: normalizeEmail(flow.email),
          createdAt: timestamp,
          updatedAt: timestamp,
          ...(flow.emailAuthoritative ? { emailVerifiedAt: timestamp } : {}),
        };
        yield* insert(usersTable, [user]);
        yield* addIdentity(user, flow, issuer, timestamp);
        created = true;
        if (emailConfig)
          yield* enqueueProviderAccountEmail(emailConfig, user, now);
      }
    }
    const identity = (yield* identityOf(user.id, issuer))!;
    if (identity.email !== flow.email)
      yield* upsert(userIdentitiesTable, [{ ...identity, email: flow.email }]);
    yield* deleteRows(signInFlowsTable, [id]);
    if (intent === "link")
      return { userId: user.id, token: null, created: false };
    const token = yield* generateToken({ userId: user.id });
    return { userId: user.id, token: token.token, created };
  },
});

export const disconnectIdentity = action({
  name: "disconnectIdentity",
  args: {
    userId: v.string(),
    tokenId: v.string(),
    issuer: v.string(),
    name: v.string(),
    expectedPassword: v.string(),
    passwordLogin: v.boolean(),
    // Issuers users can sign in with; a removed provider's identity is no way in.
    signInIssuers: v.array(v.string()),
  },
  handler: function* ({
    userId,
    tokenId,
    issuer,
    name,
    expectedPassword,
    passwordLogin,
    signInIssuers,
  }) {
    const user = yield* getUserById({ id: userId });
    const token = yield* getTokenById({ id: tokenId });
    if (!user || token?.userId !== userId)
      throw new TRPCError({ code: "UNAUTHORIZED" });
    if (!user.password || user.password !== expectedPassword)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: passwordLogin
          ? `Confirm your email and password before disconnecting ${name}.`
          : `Confirm your password before disconnecting ${name}.`,
      });
    if (passwordLogin && !user.emailVerifiedAt)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Confirm your email and password before disconnecting ${name}.`,
      });
    const identities = yield* identitiesOfUser({ userId });
    if (
      !passwordLogin &&
      !identities.some(
        (other) =>
          other.issuer !== issuer && signInIssuers.includes(other.issuer),
      )
    )
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Connect another sign-in provider before disconnecting ${name}; this server has no password sign-in.`,
      });
    const identity = identities.find((row) => row.issuer === issuer);
    if (identity) yield* deleteRows(userIdentitiesTable, [identity.id]);
    return { success: true as const };
  },
});

// With password login off, the password only confirms account changes.
export const setConfirmationPassword = action({
  name: "setConfirmationPassword",
  args: {
    userId: v.string(),
    tokenId: v.string(),
    hashedPassword: v.string(),
    now: v.number(),
  },
  handler: function* ({ userId, tokenId, hashedPassword, now }) {
    const user = yield* getUserById({ id: userId });
    const token = yield* getTokenById({ id: tokenId });
    if (!user || token?.userId !== userId)
      throw new TRPCError({ code: "UNAUTHORIZED" });
    if (user.password)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Your account already has a password.",
      });
    yield* upsert(usersTable, [
      {
        ...user,
        password: hashedPassword,
        updatedAt: new Date(now).toISOString(),
      },
    ]);
    return { success: true as const };
  },
});

// Moves Google links from the users table into user_identities.
export const migrateGoogleIdentities = action({
  name: "migrateGoogleIdentities",
  args: { after: v.optional(v.string()) },
  handler: function* ({ after }) {
    const rows = yield* selectFrom(usersTable, "byIds")
      .where((q) => (after === undefined ? q.gte("id", "") : q.gt("id", after)))
      .limit(500);
    for (const row of rows) {
      if (row.googleSubject === undefined && row.googleEmail === undefined)
        continue;
      const { googleSubject, googleEmail, ...user } = row;
      if (googleSubject) {
        const id = identityId(googleIssuer, googleSubject);
        const existing = yield* selectFrom(userIdentitiesTable, "byId")
          .where((q) => q.eq("id", id))
          .first();
        if (!existing)
          yield* insert(userIdentitiesTable, [
            {
              id,
              userId: row.id,
              issuer: googleIssuer,
              subject: googleSubject,
              email: googleEmail ?? row.email,
              createdAt: row.updatedAt,
            },
          ]);
      }
      yield* upsert(usersTable, [user]);
    }
    return rows.length === 500 ? rows[rows.length - 1]!.id : null;
  },
});
