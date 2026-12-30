import { afterEach, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { createOidcProvider } from "./oidcProvider";
import type { SignInFlow } from "./tables";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: "jwk" }), kid: "key" };
const redirect = "https://todo.example.com/api/auth/oidc/test/callback";
const flow: SignInFlow = {
  id: "state",
  providerId: "test",
  appUrl: "https://todo.example.com",
  secretHash: "hash",
  status: "exchanging",
  intent: "signin",
  nonce: "nonce",
  pkceVerifier: "v".repeat(43),
  expiresAt: Date.now() + 600_000,
};

const servers: { stop(): void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
});

function jwt(claims: Record<string, unknown>) {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const body = `${encode({ alg: "RS256", kid: "key" })}.${encode(claims)}`;
  const signature = sign(
    "RSA-SHA256",
    Buffer.from(body),
    keys.privateKey,
  ).toString("base64url");
  return `${body}.${signature}`;
}

// A minimal IdP: email lives only in userinfo, as Authelia sends it by default.
function identityProvider({
  idToken = {},
  userInfo = { email: "person@example.com", email_verified: true },
  userInfoEndpoint = true,
}: {
  idToken?: Record<string, unknown>;
  userInfo?: Record<string, unknown>;
  userInfoEndpoint?: boolean;
} = {}) {
  let issuer = "";
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/.well-known/openid-configuration")
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          ...(userInfoEndpoint
            ? { userinfo_endpoint: `${issuer}/userinfo` }
            : {}),
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          authorization_response_iss_parameter_supported: true,
        });
      if (url.pathname === "/jwks") return Response.json({ keys: [jwk] });
      if (url.pathname === "/token") {
        const form = new URLSearchParams(await request.text());
        const basic = `Basic ${Buffer.from("client:secret").toString("base64")}`;
        if (
          request.headers.get("authorization") !== basic ||
          form.get("code") !== "code" ||
          form.get("redirect_uri") !== redirect ||
          form.get("code_verifier") !== flow.pkceVerifier
        )
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        const now = Math.floor(Date.now() / 1000);
        return Response.json({
          access_token: "access",
          token_type: "Bearer",
          expires_in: 300,
          id_token: jwt({
            iss: issuer,
            aud: "client",
            sub: "subject",
            nonce: "nonce",
            iat: now,
            exp: now + 300,
            ...idToken,
          }),
        });
      }
      if (url.pathname === "/userinfo") {
        if (request.headers.get("authorization") !== "Bearer access")
          return new Response(null, { status: 401 });
        return Response.json({ sub: "subject", ...userInfo });
      }
      return new Response(null, { status: 404 });
    },
  });
  servers.push(server);
  issuer = `http://127.0.0.1:${server.port}`;
  return {
    issuer,
    provider: createOidcProvider({
      issuer,
      clientId: "client",
      clientSecret: "secret",
    }),
  };
}

async function rejects(promise: Promise<unknown>) {
  let error: unknown;
  try {
    await promise;
  } catch (cause) {
    error = cause;
  }
  expect(error).toBeInstanceOf(Error);
}

test("authorization URL carries PKCE, nonce, state, and the callback", async () => {
  const { issuer, provider } = identityProvider();
  const url = new URL(await provider.authorizationUrl(flow, redirect));
  expect(url.origin + url.pathname).toBe(`${issuer}/authorize`);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: "client",
    response_type: "code",
    redirect_uri: redirect,
    scope: "openid email profile",
    state: flow.id,
    nonce: "nonce",
    code_challenge: createHash("sha256")
      .update(flow.pkceVerifier!)
      .digest("base64url"),
    code_challenge_method: "S256",
  });
});

test("reads the email from userinfo and trusts it only when verified", async () => {
  const { issuer, provider } = identityProvider();
  expect(
    await provider.verify({ code: "code", iss: issuer }, flow, redirect),
  ).toEqual({
    subject: "subject",
    email: "person@example.com",
    emailAuthoritative: true,
  });
  const unverified = identityProvider({
    userInfo: { email: "person@example.com" },
  });
  expect(
    (
      await unverified.provider.verify(
        { code: "code", iss: unverified.issuer },
        flow,
        redirect,
      )
    ).emailAuthoritative,
  ).toBe(false);
});

const tokenEmail = { email: "token@example.com", email_verified: true };
for (const [label, options, expected] of [
  [
    "the ID token's email when userinfo has none",
    { idToken: tokenEmail, userInfo: {} },
    { email: "token@example.com", emailAuthoritative: true },
  ],
  [
    "the ID token when the IdP has no userinfo endpoint",
    { idToken: tokenEmail, userInfoEndpoint: false },
    { email: "token@example.com", emailAuthoritative: true },
  ],
  [
    "the ID token's email_verified when userinfo omits it",
    { idToken: tokenEmail, userInfo: { email: "token@example.com" } },
    { email: "token@example.com", emailAuthoritative: true },
  ],
  [
    "userinfo's email_verified over the ID token's",
    {
      idToken: tokenEmail,
      userInfo: { email: "token@example.com", email_verified: false },
    },
    { email: "token@example.com", emailAuthoritative: false },
  ],
  [
    "no email_verified from userinfo that names no address",
    {
      idToken: { email: "token@example.com", email_verified: false },
      userInfo: { email_verified: true },
    },
    { email: "token@example.com", emailAuthoritative: false },
  ],
  [
    "no email_verified from the ID token for another address",
    { idToken: tokenEmail, userInfo: { email: "other@example.com" } },
    { email: "other@example.com", emailAuthoritative: false },
  ],
] as const) {
  test(`uses ${label}`, async () => {
    const { issuer, provider } = identityProvider(options);
    expect(
      await provider.verify({ code: "code", iss: issuer }, flow, redirect),
    ).toMatchObject(expected);
  });
}

for (const [label, options, iss] of [
  ["a wrong nonce", { idToken: { nonce: "other" } }, undefined],
  ["another audience", { idToken: { aud: "other" } }, undefined],
  ["a missing email", { userInfo: {} }, undefined],
  ["another userinfo subject", { userInfo: { sub: "other" } }, undefined],
  ["another issuer in the callback", {}, "https://evil.example.com"],
] as const) {
  test(`rejects ${label}`, async () => {
    const idp = identityProvider(options);
    await rejects(
      idp.provider.verify(
        { code: "code", iss: iss ?? idp.issuer },
        flow,
        redirect,
      ),
    );
  });
}

test("rejects a callback without the issuer the IdP promises to send", async () => {
  const { provider } = identityProvider();
  await rejects(provider.verify({ code: "code" }, flow, redirect));
});
