import { randomBytes } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { Context } from "../trpc";
import { flowCookie } from "./routes";
import type { DB } from "@will-be-done/hyperdb";
import type { BackendAnalytics } from "../analytics";
import { z } from "zod";
import {
  enforceRateLimit,
  protectedProcedure,
  publicProcedure,
  router,
} from "../trpc";
import {
  disconnectProvider,
  googlePolicy,
  requireProvider,
  routeBase,
  type SignInService,
} from "./service";
import type { SignInProviders } from "./registry";

const provider = z.string().regex(/^[a-z0-9_]{1,32}$/);
const proof = z.object({
  provider,
  id: z.string().regex(/^[\w-]{43}$/),
  secret: z.string().regex(/^[\w-]{43}$/),
  completion: z
    .string()
    .regex(/^[\w-]{43}$/)
    .optional(),
});
const beginInput = z.object({ provider, desktop: z.boolean().optional() });
async function begin(
  service: SignInService,
  ctx: Context,
  desktop?: boolean,
  link = false,
) {
  const initiator = randomBytes(32).toString("base64url");
  if (!desktop && !ctx.setCookie)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Start sign-in over HTTP.",
    });
  const flow = await service.begin(
    link ? { userId: ctx.user!.id, tokenId: ctx.tokenId! } : undefined,
    desktop ? { desktop: true } : { initiator },
    ctx.origin,
  );
  if (!desktop)
    ctx.setCookie!(
      flowCookie(
        new URL(flow.launchUrl).origin,
        routeBase(service.definition),
        flow.id,
        initiator,
        600,
      ),
    );
  return flow;
}
const password = z.string().min(8).max(1024);
export const signInRouter = (
  db: DB,
  providers: SignInProviders,
  analytics?: BackendAnalytics,
) => {
  const service = (id: string) => requireProvider(providers.byId.get(id));
  return router({
    beginSignIn: publicProcedure
      .input(beginInput)
      .use(enforceRateLimit("signInAuth"))
      .mutation(({ ctx, input }) =>
        begin(service(input.provider), ctx, input.desktop),
      ),
    beginLink: protectedProcedure
      .input(beginInput)
      .use(enforceRateLimit("signInAuth"))
      .mutation(({ ctx, input }) =>
        begin(service(input.provider), ctx, input.desktop, true),
      ),
    poll: publicProcedure
      .input(proof)
      .use(enforceRateLimit("signInPoll"))
      .mutation(({ input }) => service(input.provider).poll(input)),
    completeSignIn: publicProcedure
      .input(proof)
      .use(enforceRateLimit("signInAuth"))
      .mutation(({ input }) => service(input.provider).completeSignIn(input)),
    completeLink: protectedProcedure
      .input(proof.extend({ password }))
      .use(enforceRateLimit("signInAuth"))
      .mutation(({ input, ctx }) =>
        service(input.provider).completeLink(
          input,
          { userId: ctx.user.id, tokenId: ctx.tokenId! },
          input.password,
        ),
      ),
    cancel: publicProcedure
      .input(proof)
      .use(enforceRateLimit("signInPoll"))
      .mutation(({ input }) => service(input.provider).cancel(input)),
    disconnect: protectedProcedure
      .input(z.object({ provider, password }))
      .use(enforceRateLimit("signInAuth"))
      .mutation(({ input, ctx }) => {
        const session = { userId: ctx.user.id, tokenId: ctx.tokenId! };
        const configured = providers.byId.get(input.provider);
        if (configured) return configured.disconnect(session, input.password);
        // A user can still drop Google after the server stops offering it.
        if (input.provider !== "google") requireProvider(undefined);
        return disconnectProvider(
          db,
          { kind: "google", policy: googlePolicy },
          session,
          input.password,
          { rules: providers.rules, analytics },
        );
      }),
  });
};
