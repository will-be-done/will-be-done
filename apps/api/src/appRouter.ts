import { z } from "zod";
import { asyncDispatch, selectAsync, type DB } from "@will-be-done/hyperdb";
import { currentDailyBackground } from "./dailyBackground/dailyBackground";
import { TRPCError } from "@trpc/server";
import {
  enforceRateLimit,
  protectedProcedure,
  publicProcedure,
  router,
} from "./trpc";
import {
  generateToken,
  getTokensByUserId,
  getUserByEmail,
  getUserByNormalizedEmail,
  getUserById,
  register,
  revokeToken,
} from "./slices/authSlice";
import { createAgent, deleteAgent, listUserAgents } from "./slices/agentsSlice";
import {
  subscriptionManager,
  type NotificationData,
} from "./subscriptionManager";
import { State } from "./utils/State";
import type { CaptchaConfig } from "./captcha/types";
import { verifyCaptchaTokenWithTimeout } from "./captcha/verifyCaptchaToken";
import { importFromTodoist } from "./todoist/importTodoist";
import {
  DatabaseAccessDeniedError,
  ensureDatabaseAccessOrCreate,
} from "./services/databaseAccess";
import { assertSupportedSyncVersion } from "./syncVersion";
import { noopBackendAnalytics, type BackendAnalytics } from "./analytics";

import {
  changeAccountEmail,
  requireAccountEmail,
  type AccountEmailService,
} from "./email/service";

import type { FeedbackService } from "./email/feedback";
import { legacyGoogleRouter, signInRouter } from "./sso/router";
import { identitiesOfUser, setConfirmationPassword } from "./sso/actions";
import { googleIssuer } from "./sso/tables";
import { noSignInProviders, type SignInProviders } from "./sso/registry";
import type { Context } from "effect";
import { calendarsRouter } from "./calendars/router";
import { sharingRouter } from "./sharing/router";
import { authenticateGuest } from "./sharing/guests";
import type { CalendarServices } from "./calendars/scheduler";

const CAPTCHA_VERIFICATION_TIMEOUT_MS = 10_000;

export interface AppRouterDependencies {
  mainDB: DB;
  captchaConfig: CaptchaConfig | null;
  analytics?: BackendAnalytics;
  accountEmail?: AccountEmailService;
  // Set when WBD_FEEDBACK_EMAIL and email delivery are configured.
  feedback?: FeedbackService;
  signIn?: SignInProviders;
  // Absent when calendar connections are turned off.
  calendars?: Context.Context<CalendarServices>;
  // Set when WBD_UNSPLASH_ACCESS_KEY is configured.
  dailyBackgroundEnabled?: boolean;
}

export function createAppRouter({
  mainDB,
  captchaConfig,
  analytics = noopBackendAnalytics,
  accountEmail,
  feedback,
  signIn = noSignInProviders,
  calendars,
  dailyBackgroundEnabled = false,
}: AppRouterDependencies) {
  const { passwordLogin } = signIn.rules;
  const requirePasswordLogin = () => {
    if (!passwordLogin)
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "This server signs in only through its sign-in providers, not with a password.",
      });
  };
  const checkDatabaseAccess = async (
    dbId: string,
    dbType: "user" | "space",
    userId: string,
    write = false,
  ) => {
    try {
      await ensureDatabaseAccessOrCreate(
        { dbId, dbType, userId, write },
        mainDB,
      );
    } catch (error) {
      if (error instanceof DatabaseAccessDeniedError) {
        throw new TRPCError({ code: "FORBIDDEN", message: error.message });
      }
      throw error;
    }
  };

  const signInRoutes = signInRouter(mainDB, signIn, analytics);
  return router({
    signIn: signInRoutes,
    google: legacyGoogleRouter(signInRoutes),
    calendars: calendarsRouter(mainDB, calendars, (spaceId, userId, write) =>
      checkDatabaseAccess(spaceId, "space", userId, write),
    ),
    sharing: sharingRouter(mainDB, accountEmail),
    // Null until a photo was fetched, which needs WBD_UNSPLASH_ACCESS_KEY.
    dailyBackground: protectedProcedure.query(async () => {
      if (!dailyBackgroundEnabled) return null;
      const row = await selectAsync(mainDB, {
        selector: currentDailyBackground,
        args: {},
      });
      if (!row) return null;
      const { id: _, fetchedAt: __, ...photo } = row;
      return photo;
    }),
    getAuthConfig: publicProcedure.query(() => ({
      emailEnabled: accountEmail?.enabled ?? false,
      // For cached web builds, see legacyGoogleRouter.
      googleEnabled: signIn.byId.has("google"),
      providers: [...signIn.byId.values()].map(({ definition }) => ({
        id: definition.id,
        kind: definition.kind,
        name: definition.policy.name,
      })),
      passwordLogin,
      feedbackEnabled: Boolean(feedback),
    })),
    sendFeedback: protectedProcedure
      .use(enforceRateLimit("feedback"))
      .input(z.object({ message: z.string().trim().min(1).max(20_000) }))
      .mutation(async ({ ctx, input }) => {
        if (!feedback)
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Feedback email is not configured on this server.",
          });
        await feedback.send(
          { userId: ctx.user.id, email: ctx.user.email },
          input.message,
        );
        return { success: true as const };
      }),
    getAccount: protectedProcedure.query(async ({ ctx }) => {
      const user = await asyncDispatch(
        mainDB,
        getUserById({ id: ctx.user.id }),
      );
      if (!user) throw new TRPCError({ code: "UNAUTHORIZED" });
      const identities = await selectAsync(mainDB, {
        selector: identitiesOfUser,
        args: { userId: user.id },
      });
      // Configured providers, plus Google while connected so it can be dropped.
      const connections = [
        ...[...signIn.byId.values()].map(({ definition }) => ({
          provider: definition.id,
          issuer: definition.policy.issuer,
        })),
        ...(signIn.byId.has("google")
          ? []
          : [{ provider: "google", issuer: googleIssuer }]),
      ].flatMap(({ provider, issuer }) => {
        const identity = identities.find((row) => row.issuer === issuer);
        return identity ? [{ provider, email: identity.email }] : [];
      });
      return {
        id: user.id,
        email: user.email,
        emailVerifiedAt: user.emailVerifiedAt ?? null,
        hasPassword: Boolean(user.password),
        connections,
        // For cached web builds, see legacyGoogleRouter.
        googleEmail:
          connections.find((row) => row.provider === "google")?.email ?? null,
      };
    }),
    setConfirmationPassword: protectedProcedure
      .input(z.object({ password: z.string().min(8).max(1024) }))
      .use(enforceRateLimit("signInAuth"))
      .mutation(async ({ ctx, input }) => {
        if (passwordLogin)
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Use the emailed password setup link to set a password.",
          });
        return asyncDispatch(
          mainDB,
          setConfirmationPassword({
            userId: ctx.user.id,
            tokenId: ctx.tokenId!,
            hashedPassword: await Bun.password.hash(input.password),
            now: Date.now(),
          }),
        );
      }),
    requestEmailVerification: protectedProcedure
      .use(enforceRateLimit("accountEmailSend"))
      .mutation(({ ctx }) =>
        requireAccountEmail(accountEmail).requestVerification(ctx.user.id),
      ),
    changeEmail: protectedProcedure
      .input(
        z.object({
          email: z.string().trim().pipe(z.email()),
          password: z.string().min(1).max(1024).optional(),
        }),
      )
      .use(enforceRateLimit("accountEmailSend"))
      .mutation(({ ctx, input }) => {
        if (!ctx.tokenId) throw new TRPCError({ code: "UNAUTHORIZED" });
        const actor = { userId: ctx.user.id, tokenId: ctx.tokenId };
        return accountEmail?.enabled
          ? accountEmail.changeEmail(actor, input.email, input.password)
          : changeAccountEmail(mainDB, actor, input.email, input.password);
      }),
    confirmEmailChange: publicProcedure
      .input(z.object({ token: z.string().min(1).max(128) }))
      .use(enforceRateLimit("accountEmailConsume"))
      .mutation(({ input }) =>
        requireAccountEmail(accountEmail).confirmEmailChange(input.token),
      ),
    verifyEmail: publicProcedure
      .input(z.object({ token: z.string().min(1).max(128) }))
      .use(enforceRateLimit("accountEmailConsume"))
      .mutation(({ input }) =>
        requireAccountEmail(accountEmail).verify(input.token),
      ),
    requestPasswordReset: publicProcedure
      .input(z.object({ email: z.email() }))
      .use(enforceRateLimit("accountEmailSend"))
      .mutation(({ input }) => {
        requirePasswordLogin();
        return requireAccountEmail(accountEmail).requestReset(input.email);
      }),
    resetPassword: publicProcedure
      .input(
        z.object({
          token: z.string().min(1).max(128),
          password: z.string().min(8).max(1024),
        }),
      )
      .use(enforceRateLimit("accountEmailConsume"))
      .mutation(({ input }) => {
        requirePasswordLogin();
        return requireAccountEmail(accountEmail).reset(
          input.token,
          input.password,
        );
      }),
    onChangesAvailable: publicProcedure
      .input(
        z.object({
          dbId: z.string(),
          dbType: z.union([z.literal("user"), z.literal("space")]),
          syncVersion: z.number().int().optional(),
          // A guest of a public link.
          shareToken: z.string().min(1).max(128).optional(),
        }),
      )
      // Checks run before the generator is returned: the client syncs when a
      // subscription starts, and one that fails after starting would loop.
      .subscription(async (opts) => {
        assertSupportedSyncVersion(opts.input.syncVersion);
        const { shareToken, dbId, dbType } = opts.input;
        const currentUser = async () =>
          opts.ctx.revalidateUser
            ? await opts.ctx.revalidateUser()
            : opts.ctx.user;
        const authorized = async () =>
          shareToken
            ? dbType === "space" &&
              (await authenticateGuest(shareToken, mainDB))?.spaceId === dbId
            : Boolean(await currentUser());
        if (shareToken) {
          if (!(await authorized()))
            throw new TRPCError({ code: "UNAUTHORIZED" });
        } else {
          const user = await currentUser();
          if (!user) throw new TRPCError({ code: "UNAUTHORIZED" });
          await checkDatabaseAccess(dbId, dbType, user.id);
        }

        return (async function* () {
          const state = new State<NotificationData[]>([]);
          const unsubscribe = await subscriptionManager.subscribe(
            opts.input.dbId,
            opts.input.dbType,
            (data) => {
              state.modify((notifications) => [...notifications, data]);
            },
          );
          const abortController = new AbortController();
          const abort = () => abortController.abort(opts.signal?.reason);
          if (opts.signal?.aborted) abort();
          else opts.signal?.addEventListener("abort", abort, { once: true });

          try {
            while (true) {
              await state.when(
                (notifications) => notifications.length > 0,
                abortController.signal,
              );
              const notifications = state.get();
              state.set([]);

              for (const notification of notifications) {
                if (!(await authorized())) {
                  throw new TRPCError({ code: "UNAUTHORIZED" });
                }
                yield notification;
              }
            }
          } finally {
            abortController.abort();
            opts.signal?.removeEventListener("abort", abort);
            await unsubscribe();
          }
        })();
      }),

    listTokens: protectedProcedure.query(async (opts) => {
      if (!opts.ctx.user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }

      // An assistant's tokens are listed and revoked with the assistant.
      return (
        await asyncDispatch(
          mainDB,
          getTokensByUserId({ userId: opts.ctx.user.id }),
        )
      )
        .filter((token) => token.agentId === undefined)
        .map(
          ({ id, createdAt, lastUsedAt, lastUsedIp, lastUsedUserAgent }) => ({
            id,
            createdAt,
            ...(lastUsedAt !== undefined ? { lastUsedAt } : {}),
            ...(lastUsedIp !== undefined ? { lastUsedIp } : {}),
            ...(lastUsedUserAgent !== undefined ? { lastUsedUserAgent } : {}),
          }),
        );
    }),

    createToken: protectedProcedure.mutation(async (opts) => {
      if (!opts.ctx.user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }

      const created = await asyncDispatch(
        mainDB,
        generateToken({
          userId: opts.ctx.user.id,
          authorizedByToken: opts.ctx.tokenId,
        }),
      );
      analytics.capture({
        name: "api_token_created",
        distinctId: opts.ctx.user.id,
      });
      return { id: created.token, createdAt: created.createdAt };
    }),

    deleteToken: protectedProcedure
      .input(z.object({ tokenId: z.string() }))
      .mutation(async (opts) => {
        if (!opts.ctx.user) {
          throw new TRPCError({ code: "UNAUTHORIZED" });
        }

        const deleted = await asyncDispatch(
          mainDB,
          revokeToken({
            tokenId: opts.input.tokenId,
            userId: opts.ctx.user.id,
          }),
        );
        if (!deleted) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Token not found",
          });
        }

        return { success: true };
      }),

    listAgents: protectedProcedure.query(async (opts) => {
      if (!opts.ctx.user) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      return await asyncDispatch(
        mainDB,
        listUserAgents({ userId: opts.ctx.user.id }),
      );
    }),

    createAgent: protectedProcedure
      .input(z.object({ name: z.string().trim().min(1).max(100) }))
      .mutation(async (opts) => {
        if (!opts.ctx.user) {
          throw new TRPCError({ code: "UNAUTHORIZED" });
        }
        const created = await asyncDispatch(
          mainDB,
          createAgent({ userId: opts.ctx.user.id, name: opts.input.name }),
        );
        analytics.capture({
          name: "ai_agent_created",
          distinctId: opts.ctx.user.id,
        });
        return created;
      }),

    deleteAgent: protectedProcedure
      .input(z.object({ agentId: z.string() }))
      .mutation(async (opts) => {
        if (!opts.ctx.user) {
          throw new TRPCError({ code: "UNAUTHORIZED" });
        }
        const deleted = await asyncDispatch(
          mainDB,
          deleteAgent({
            userId: opts.ctx.user.id,
            agentId: opts.input.agentId,
          }),
        );
        if (!deleted) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Agent not found",
          });
        }
        return { success: true };
      }),

    getCaptchaConfig: publicProcedure.query(() => ({
      enabled: captchaConfig !== null,
      siteKey: captchaConfig?.WBD_CF_CAPTCHA_SITE_KEY ?? null,
    })),

    register: publicProcedure
      .input(
        z.object({
          email: z.email(),
          password: z.string().min(8),
          captchaToken: z.string().optional(),
        }),
      )
      .use(enforceRateLimit("register"))
      .mutation(async (opts) => {
        requirePasswordLogin();
        const { email, password, captchaToken } = opts.input;
        const requestId = opts.ctx.requestId ?? "internal";
        const requestStartedAt = performance.now();

        const runStage = async <T>(
          stage: string,
          operation: () => Promise<T>,
        ): Promise<T> => {
          const startedAt = performance.now();
          console.log(`[Register ${requestId}] ${stage} started`);
          const slowWarning = setTimeout(() => {
            console.warn(
              `[Register ${requestId}] ${stage} is still running after 5s`,
            );
          }, 5_000);

          try {
            const result = await operation();
            console.log(
              `[Register ${requestId}] ${stage} completed in ${Math.round(performance.now() - startedAt)}ms`,
            );
            return result;
          } catch (error) {
            console.error(
              `[Register ${requestId}] ${stage} failed after ${Math.round(performance.now() - startedAt)}ms`,
              error,
            );
            throw error;
          } finally {
            clearTimeout(slowWarning);
          }
        };

        console.log(
          `[Register ${requestId}] request started; captcha=${captchaConfig ? "enabled" : "disabled"}`,
        );

        if (captchaConfig) {
          if (!captchaToken) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Captcha verification required",
            });
          }

          const isValid = await runStage("captcha verification", () =>
            verifyCaptchaTokenWithTimeout(
              captchaToken,
              captchaConfig.WBD_CF_CAPTCHA_SECRET_KEY!,
              CAPTCHA_VERIFICATION_TIMEOUT_MS,
            ),
          );

          if (!isValid) {
            throw new TRPCError({
              code: "BAD_REQUEST",
              message: "Captcha verification failed",
            });
          }
        }

        const hashedPassword = await runStage("password hashing", () =>
          Bun.password.hash(password),
        );
        const result = await runStage("database transaction", () =>
          accountEmail?.enabled
            ? accountEmail.register(email, hashedPassword)
            : asyncDispatch(mainDB, register({ email, hashedPassword })),
        );
        console.log(
          `[Register ${requestId}] request completed in ${Math.round(performance.now() - requestStartedAt)}ms`,
        );
        analytics.capture({
          name: "user_signed_up",
          distinctId: result.userId,
          properties: {
            captcha_enabled: captchaConfig !== null,
            auth_method: "password",
          },
        });
        return result;
      }),

    importTodoist: protectedProcedure
      .input(z.object({ apiToken: z.string().min(1) }))
      .use(enforceRateLimit("todoistImport"))
      .mutation(async (opts) => importFromTodoist(opts.input.apiToken)),

    login: publicProcedure
      .input(
        z.object({
          email: z.email(),
          password: z.string().min(8),
        }),
      )
      .use(enforceRateLimit("login"))
      .mutation(async (opts) => {
        requirePasswordLogin();
        const { email, password } = opts.input;
        const user =
          (await asyncDispatch(mainDB, getUserByEmail({ email }))) ??
          (await asyncDispatch(mainDB, getUserByNormalizedEmail({ email })));
        if (!user?.password) {
          throw new Error("Invalid credentials");
        }

        const isValid = await Bun.password.verify(password, user.password);
        if (!isValid) {
          throw new Error("Invalid credentials");
        }

        const result = await asyncDispatch(
          mainDB,
          generateToken({ userId: user.id, expectedPassword: user.password }),
        );
        analytics.capture({
          name: "login_succeeded",
          distinctId: user.id,
          properties: { auth_method: "password" },
        });
        return result;
      }),
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;
