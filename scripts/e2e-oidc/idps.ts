// The identity providers of compose.yaml: their users, clients, and config
// files, shared by server.ts and the specs.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const clientId = "will-be-done";
export const clientSecret = "e2e-only-client-secret-0123456789";
export const userPassword = "e2e-Password-0123";
export const pocketIdKey = "e2e-only-static-api-key-0123456789";

// One server also has password sign-in, the other only the providers.
export const servers = {
  password: { apiPort: 3210, webPort: 5180 },
  ssoOnly: { apiPort: 3211, webPort: 5181 },
};
export const appUrl = (server: keyof typeof servers) =>
  `http://127.0.0.1:${servers[server].webPort}`;

export const idps = [
  {
    id: "keycloak",
    name: "Keycloak",
    issuer: "http://localhost:5301/realms/e2e",
    verifiesEmail: true,
  },
  {
    id: "authentik",
    name: "Authentik",
    issuer: "http://localhost:5302/application/o/will-be-done/",
    // Its default email scope always says `email_verified: false`.
    verifiesEmail: false,
  },
  {
    id: "authelia",
    name: "Authelia",
    // Authelia serves OIDC only over HTTPS.
    issuer: "https://127.0.0.1:5303",
    verifiesEmail: true,
  },
  {
    id: "pocketid",
    name: "Pocket ID",
    issuer: "http://localhost:5304",
    verifiesEmail: true,
  },
] as const;
export type Idp = (typeof idps)[number];

const usernames = ["newcomer", "member", "linker", "shared"] as const;
export type Username = (typeof usernames)[number];

// `shared` has the same address everywhere; the others are per provider, so
// one provider's specs never match another's accounts.
export const emailOf = (idp: Idp, username: Username) =>
  username === "shared"
    ? "shared@example.com"
    : `${username}-${idp.id}@example.com`;

const usersOf = (id: Idp["id"]) => {
  const idp = idps.find((row) => row.id === id)!;
  return usernames.map((username) => ({
    username,
    email: emailOf(idp, username),
  }));
};
const redirectUris = (id: Idp["id"]) =>
  (["password", "ssoOnly"] as const).map(
    (server) => `${appUrl(server)}/api/auth/oidc/${id}/callback`,
  );

const keycloakRealm = () => ({
  realm: "e2e",
  enabled: true,
  sslRequired: "none",
  clients: [
    {
      clientId,
      secret: clientSecret,
      publicClient: false,
      standardFlowEnabled: true,
      redirectUris: redirectUris("keycloak"),
    },
  ],
  users: usersOf("keycloak").map(({ username, email }) => ({
    username,
    email,
    emailVerified: true,
    enabled: true,
    firstName: username,
    lastName: "E2E",
    credentials: [{ type: "password", value: userPassword }],
  })),
});

const find = (model: string, field: string, value: string) =>
  `!Find [${model}, [${field}, ${value}]]`;
const authentikBlueprint = () => `version: 1
metadata:
  name: Will Be Done E2E
entries:
${[
  "Default - Authentication flow",
  "Default - Provider authorization flow (implicit consent)",
  "Default - Provider invalidation flow",
  "System - OAuth2 Provider - Scopes",
]
  .map(
    (name) => `  - model: authentik_blueprints.metaapplyblueprint
    attrs:
      identifiers:
        name: ${name}
      required: true
`,
  )
  .join("")}  - model: authentik_providers_oauth2.oauth2provider
    id: provider
    identifiers:
      name: will-be-done
    attrs:
      authorization_flow: ${find("authentik_flows.flow", "slug", "default-provider-authorization-implicit-consent")}
      invalidation_flow: ${find("authentik_flows.flow", "slug", "default-provider-invalidation-flow")}
      signing_key: ${find("authentik_crypto.certificatekeypair", "name", "authentik Self-signed Certificate")}
      client_type: confidential
      grant_types: [authorization_code]
      client_id: ${clientId}
      client_secret: ${clientSecret}
      redirect_uris:
${redirectUris("authentik")
  .map((url) => `        - { matching_mode: strict, url: "${url}" }\n`)
  .join("")}      property_mappings:
${["openid", "email", "profile"]
  .map(
    (scope) =>
      `        - ${find("authentik_providers_oauth2.scopemapping", "managed", `goauthentik.io/providers/oauth2/scope-${scope}`)}\n`,
  )
  .join("")}  - model: authentik_core.application
    identifiers:
      slug: will-be-done
    attrs:
      name: Will Be Done
      provider: !KeyOf provider
${usersOf("authentik")
  .map(
    ({ username, email }) => `  - model: authentik_core.user
    identifiers:
      username: ${username}
    attrs:
      name: ${username}
      email: ${email}
      password: ${userPassword}
`,
  )
  .join("")}`;

const hash = (...args: string[]) =>
  execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "ghcr.io/authelia/authelia:4.39.28",
      "authelia",
      "crypto",
      "hash",
      "generate",
      ...args,
    ],
    { encoding: "utf8" },
  )
    .trim()
    .replace(/^Digest: /, "");

const autheliaUsers = () => {
  const password = hash("argon2", "--iterations=1", "--password", userPassword);
  return {
    users: Object.fromEntries(
      usersOf("authelia").map(({ username, email }) => [
        username,
        { displayname: username, email, password },
      ]),
    ),
  };
};
const autheliaConfig = (jwk: string) => ({
  server: {
    address: "tcp://0.0.0.0:9091",
    tls: { certificate: "/config/cert.pem", key: "/config/key.pem" },
  },
  identity_validation: {
    reset_password: { jwt_secret: "e2e-only-reset-password-secret-0123" },
  },
  authentication_backend: { file: { path: "/config/users.yml" } },
  access_control: { default_policy: "one_factor" },
  session: {
    secret: "e2e-only-session-secret-0123456789",
    cookies: [{ domain: "127.0.0.1", authelia_url: "https://127.0.0.1:5303" }],
  },
  regulation: { max_retries: 0 },
  storage: {
    encryption_key: "e2e-only-storage-encryption-key-0123",
    local: { path: "/tmp/db.sqlite3" },
  },
  notifier: { filesystem: { filename: "/tmp/notification.txt" } },
  identity_providers: {
    oidc: {
      hmac_secret: "e2e-only-hmac-secret-0123456789-0123456789",
      jwks: [{ key: jwk }],
      clients: [
        {
          client_id: clientId,
          client_name: "Will Be Done",
          client_secret: hash("pbkdf2", "--password", clientSecret),
          authorization_policy: "one_factor",
          consent_mode: "implicit",
          redirect_uris: redirectUris("authelia"),
          scopes: ["openid", "email", "profile"],
          token_endpoint_auth_method: "client_secret_basic",
        },
      ],
    },
  },
});

export function writeConfigs(dir: string) {
  const write = (file: string, content: string | object) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(
      path.join(dir, file),
      // JSON is YAML too.
      typeof content === "string" ? content : JSON.stringify(content, null, 2),
    );
  };
  write("keycloak/realm.json", keycloakRealm());
  write("authentik/will-be-done.yaml", authentikBlueprint());
  write("authelia/users.yml", autheliaUsers());
  const certificate = path.join(dir, "authelia/cert.pem");
  const key = path.join(dir, "authelia/key.pem");
  execFileSync(
    "openssl",
    [
      ..."req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=127.0.0.1".split(
        " ",
      ),
      ..."-addext subjectAltName=IP:127.0.0.1".split(" "),
      "-keyout",
      key,
      "-out",
      certificate,
    ],
    { stdio: "ignore" },
  );
  write(
    "authelia/configuration.yml",
    autheliaConfig(fs.readFileSync(key, "utf8")),
  );
  return { certificate };
}

async function pocketId<T>(route: string, body: object) {
  const response = await fetch(`http://localhost:5304/api/admin${route}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": pocketIdKey },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(
      `Pocket ID ${route}: ${response.status} ${await response.text()}`,
    );
  return (await response.json()) as T;
}

const pocketIdUserId = (username: Username) =>
  `00000000-0000-4000-8000-00000000000${usernames.indexOf(username) + 1}`;

export async function seedPocketId() {
  await pocketId("/clients", {
    id: clientId,
    name: "Will Be Done",
    callbackURLs: redirectUris("pocketid"),
    // Pocket ID asks for consent only the first time.
    skipConsent: true,
  });
  await pocketId(`/clients/${clientId}/secrets`, { secret: clientSecret });
  for (const { username, email } of usersOf("pocketid"))
    await pocketId("/users", {
      id: pocketIdUserId(username),
      username,
      email,
      emailVerified: true,
      firstName: username,
      displayName: username,
    });
}

// Pocket ID has no passwords; an admin's login code stands in for a passkey.
export const pocketIdLoginCode = async (username: Username) =>
  (
    await pocketId<{ token: string }>(
      `/users/${pocketIdUserId(username)}/one-time-access-token`,
      { ttl: "15m" },
    )
  ).token;
