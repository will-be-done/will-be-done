import { randomBytes } from "node:crypto";
import { asyncDispatch, selectAsync, type DB } from "@will-be-done/hyperdb";
import { TRPCError } from "@trpc/server";
import type { GoogleConfig } from "./googleConfig";
import { resolveGoogleAppUrl } from "./googleConfig";
import { googleIssuer, type SignInFlow } from "./tables";
import type { CallbackParams, SignInProvider } from "./provider";
import { createGoogleProvider } from "./googleProvider";
import { createOidcProvider } from "./oidcProvider";
import type { OidcProviderConfig } from "./config";
import {
  cancelFlow,
  findFlow,
  flowError,
  claimCallback,
  finishCallback,
  completeSignInFlow,
  disconnectIdentity,
  hashSecret,
  insertFlow,
  launchFlow,
  readFlowStatus,
  type ProviderPolicy,
} from "./actions";
import { getUserById } from "../slices/authSlice";
import type { BackendAnalytics } from "../analytics";
import { noopBackendAnalytics } from "../analytics";
import type { EmailTemplateConfig } from "../email/config";

const randomSecret = () => randomBytes(32).toString("base64url");
export interface SignInProof {
  id: string;
  secret: string;
  completion?: string;
}
export interface SignInSession {
  userId: string;
  tokenId: string;
}
// Callers pass wider objects (e.g. with `password`); actions reject unknown args.
const proofArgs = ({ id, secret, completion }: SignInProof) => ({
  id,
  secret,
  completion,
});

export interface ProviderDefinition {
  // "google", or the OIDC provider's slug from WBD_OIDC_PROVIDERS.
  id: string;
  kind: "google" | "oidc";
  policy: ProviderPolicy;
  appUrl: string;
  resolveAppUrl(origin?: string): string;
  provider: SignInProvider;
}

export const routeBase = (
  definition: Pick<ProviderDefinition, "id" | "kind">,
) =>
  definition.kind === "google"
    ? "/api/auth/google"
    : `/api/auth/oidc/${definition.id}`;

export const googlePolicy: ProviderPolicy = {
  issuer: googleIssuer,
  name: "Google",
  signup: true,
  linkByEmail: false,
};

export function googleDefinition(
  config: GoogleConfig,
  provider: SignInProvider = createGoogleProvider(config),
): ProviderDefinition {
  return {
    id: "google",
    kind: "google",
    policy: googlePolicy,
    appUrl: config.appUrl,
    resolveAppUrl: (origin) => resolveGoogleAppUrl(config, origin),
    provider,
  };
}

export function oidcDefinition(
  config: OidcProviderConfig,
  appUrl: string,
  provider: SignInProvider = createOidcProvider(config),
): ProviderDefinition {
  return {
    id: config.id,
    kind: "oidc",
    policy: {
      issuer: config.issuer,
      name: config.name,
      signup: config.signup,
      linkByEmail: config.linkByEmail,
    },
    appUrl,
    resolveAppUrl(origin = appUrl) {
      if (origin !== appUrl) throw new Error("Unsupported sign-in origin");
      return origin;
    },
    provider,
  };
}

export interface SignInRules {
  passwordLogin: boolean;
  // Issuers of every configured provider: the ways an account can sign in.
  signInIssuers: string[];
}

export const defaultRules: SignInRules = {
  passwordLogin: true,
  signInIssuers: [],
};

async function confirmPassword(
  db: DB,
  session: SignInSession,
  password: string,
  rules: SignInRules,
) {
  const user = await selectAsync(db, {
    selector: getUserById,
    args: { id: session.userId },
  });
  if (!user?.password && !rules.passwordLogin)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "Set a password in Account settings first. It confirms changes to your sign-in providers.",
    });
  if (!user?.password || !(await Bun.password.verify(password, user.password)))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: rules.passwordLogin
        ? "Incorrect password. Use email password recovery if you need to set one."
        : "Incorrect password.",
    });
  return user.password;
}

export async function disconnectProvider(
  db: DB,
  definition: Pick<ProviderDefinition, "kind"> & { policy: ProviderPolicy },
  session: SignInSession,
  password: string,
  {
    rules = defaultRules,
    analytics = noopBackendAnalytics,
  }: { rules?: SignInRules; analytics?: BackendAnalytics } = {},
) {
  const expectedPassword = await confirmPassword(db, session, password, rules);
  const result = await asyncDispatch(
    db,
    disconnectIdentity({
      ...session,
      issuer: definition.policy.issuer,
      name: definition.policy.name,
      expectedPassword,
      passwordLogin: rules.passwordLogin,
      signInIssuers: rules.signInIssuers,
    }),
  );
  analytics.capture({
    name: `${definition.kind}_disconnected`,
    distinctId: session.userId,
  });
  return result;
}

export function createSignInService(
  db: DB,
  definition: ProviderDefinition,
  {
    now = Date.now,
    analytics = noopBackendAnalytics,
    emailConfig,
    rules = defaultRules,
  }: {
    now?: () => number;
    analytics?: BackendAnalytics;
    emailConfig?: EmailTemplateConfig;
    rules?: SignInRules;
  } = {},
) {
  const { provider, policy } = definition;
  const base = routeBase(definition);
  const redirectUri = (flow: SignInFlow) =>
    `${definition.resolveAppUrl(flow.appUrl)}${base}/callback`;

  async function begin(
    session: SignInSession | undefined,
    binding: { initiator: string } | { desktop: true },
    origin?: string,
  ) {
    let appUrl: string;
    try {
      appUrl = definition.resolveAppUrl(origin);
    } catch {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `Unsupported ${policy.name} sign-in origin`,
      });
    }
    const id = randomSecret(),
      secret = randomSecret(),
      launch = randomSecret();
    const flow: SignInFlow = {
      id,
      providerId: definition.id,
      appUrl,
      secretHash: hashSecret(secret),
      launchHash: hashSecret(launch),
      ...("initiator" in binding
        ? { initiatorHash: hashSecret(binding.initiator) }
        : {}),
      nonce: randomSecret(),
      pkceVerifier: randomSecret(),
      status: "pending",
      intent: session ? "link" : "signin",
      ...(session ?? {}),
      expiresAt: now() + 600_000,
    };
    await asyncDispatch(db, insertFlow({ flow, now: now() }));
    return {
      id,
      secret,
      launchUrl: `${appUrl}${base}/launch?id=${id}&launch=${launch}`,
      expiresAt: flow.expiresAt,
    };
  }

  async function ownFlow(id: string) {
    const flow = await selectAsync(db, { selector: findFlow, args: { id } });
    if (!flow || flow.providerId !== definition.id) throw flowError();
    return flow;
  }

  return {
    definition,
    appUrl: definition.appUrl,
    begin,
    async returnTarget(id: string) {
      const flow = await ownFlow(id);
      return {
        appUrl: definition.resolveAppUrl(flow.appUrl),
        loopbackPort: flow.loopbackPort,
      };
    },
    async launch(
      id: string,
      launch: string,
      cookie: string,
      binding: { initiator?: string; loopbackPort?: number },
    ) {
      await ownFlow(id);
      const flow = await asyncDispatch(
        db,
        launchFlow({ id, launch, cookie, ...binding, now: now() }),
      );
      try {
        return await provider.authorizationUrl(flow, redirectUri(flow));
      } catch (error) {
        console.warn(`[Sign-in] ${definition.id} launch failed`, error);
        await asyncDispatch(db, claimCallback({ id, cookie, now: now() }));
        await asyncDispatch(
          db,
          finishCallback({
            id,
            now: now(),
            error: `Could not reach ${policy.name}. Please try again.`,
          }),
        );
        return undefined;
      }
    },
    async callback(
      id: string,
      cookie: string,
      params?: CallbackParams,
      denied = false,
    ) {
      await ownFlow(id);
      const flow = await asyncDispatch(
        db,
        claimCallback({ id, cookie, now: now() }),
      );
      try {
        if (denied || !params) throw new Error("Denied");
        const profile = await provider.verify(params, flow, redirectUri(flow));
        const completion =
          flow.loopbackPort === undefined ? undefined : randomSecret();
        await asyncDispatch(
          db,
          finishCallback({ id, profile, completion, now: now() }),
        );
        return completion;
      } catch (error) {
        if (!denied)
          console.warn(`[Sign-in] ${definition.id} callback failed`, error);
        await asyncDispatch(
          db,
          finishCallback({
            id,
            now: now(),
            error: denied
              ? `${policy.name} sign-in was cancelled. Please try again.`
              : `${policy.name} sign-in failed. Please try again.`,
          }),
        );
        return undefined;
      }
    },
    poll: (proof: SignInProof) =>
      selectAsync(db, {
        selector: readFlowStatus,
        args: { ...proofArgs(proof), now: now() },
      }),
    cancel: ({ id, secret }: SignInProof) =>
      asyncDispatch(db, cancelFlow({ id, secret })),
    async completeSignIn(proof: SignInProof) {
      const result = await asyncDispatch(
        db,
        completeSignInFlow({
          ...proofArgs(proof),
          intent: "signin",
          providerId: definition.id,
          policy,
          passwordLogin: rules.passwordLogin,
          now: now(),
          emailConfig,
        }),
      );
      if (!result.token) throw new Error("Missing sign-in token");
      analytics.capture(
        result.created
          ? {
              name: "user_signed_up",
              distinctId: result.userId,
              properties: {
                captcha_enabled: false,
                auth_method: definition.kind,
              },
            }
          : {
              name: "login_succeeded",
              distinctId: result.userId,
              properties: { auth_method: definition.kind },
            },
      );
      return { userId: result.userId, token: result.token };
    },
    async completeLink(
      proof: SignInProof,
      session: SignInSession,
      password: string,
    ) {
      const expectedPassword = await confirmPassword(
        db,
        session,
        password,
        rules,
      );
      await asyncDispatch(
        db,
        completeSignInFlow({
          ...proofArgs(proof),
          userId: session.userId,
          tokenId: session.tokenId,
          intent: "link",
          providerId: definition.id,
          policy,
          passwordLogin: rules.passwordLogin,
          expectedPassword,
          now: now(),
        }),
      );
      analytics.capture({
        name: `${definition.kind}_connected`,
        distinctId: session.userId,
      });
      return { success: true as const };
    },
    disconnect: (session: SignInSession, password: string) =>
      disconnectProvider(db, definition, session, password, {
        rules,
        analytics,
      }),
  };
}
export type SignInService = ReturnType<typeof createSignInService>;

export function requireProvider(service: SignInService | undefined) {
  if (!service)
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "This sign-in provider is not configured on this server.",
    });
  return service;
}
