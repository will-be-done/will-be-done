export interface OidcProviderConfig {
  id: string;
  name: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  signup: boolean;
  linkByEmail: boolean;
}

export interface SignInConfig {
  appUrl: string | null;
  providers: OidcProviderConfig[];
  passwordLogin: boolean;
}

const isLocalhost = (url: URL) =>
  ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

export function parsePublicAppUrl(value: string, name: string) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    (url.protocol !== "https:" &&
      !(isLocalhost(url) && url.protocol === "http:"))
  ) {
    throw new Error(
      `${name} must be an HTTPS origin (HTTP is allowed on localhost)`,
    );
  }
  return url.origin;
}

function parseFlag(env: NodeJS.ProcessEnv, name: string, fallback: boolean) {
  const value = env[name]?.trim();
  if (!value) return fallback;
  if (value !== "true" && value !== "false")
    throw new Error(`${name} must be true or false`);
  return value === "true";
}

export function parseSignInConfig(
  env: NodeJS.ProcessEnv,
  googleConfigured: boolean,
): SignInConfig {
  const ids = (env.WBD_OIDC_PROVIDERS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const providers = ids.map((id): OidcProviderConfig => {
    if (!/^[a-z0-9_]{1,32}$/.test(id) || id === "google")
      throw new Error(
        `WBD_OIDC_PROVIDERS: "${id}" must be lowercase letters, digits, or underscores, and not "google"`,
      );
    const prefix = `WBD_OIDC_${id.toUpperCase()}_`;
    const read = (key: string) => env[prefix + key]?.trim() ?? "";
    const missing = ["ISSUER", "CLIENT_ID", "CLIENT_SECRET"].filter(
      (key) => !read(key),
    );
    if (missing.length)
      throw new Error(
        `Missing ${missing.map((key) => prefix + key).join(", ")} for OIDC provider "${id}"`,
      );
    const issuer = new URL(read("ISSUER"));
    if (
      issuer.protocol !== "https:" &&
      !(isLocalhost(issuer) && issuer.protocol === "http:")
    )
      throw new Error(
        `${prefix}ISSUER must use HTTPS (HTTP is allowed on localhost)`,
      );
    return {
      id,
      name: read("NAME") || id,
      // Kept verbatim: discovery requires the IdP's `issuer` to equal it, and
      // identities are keyed by it (Authentik's ends in a slash).
      issuer: read("ISSUER"),
      clientId: read("CLIENT_ID"),
      clientSecret: read("CLIENT_SECRET"),
      signup: parseFlag(env, `${prefix}SIGNUP`, true),
      linkByEmail: parseFlag(env, `${prefix}LINK_BY_EMAIL`, false),
    };
  });
  if (new Set(ids).size !== ids.length)
    throw new Error("WBD_OIDC_PROVIDERS lists a provider twice");

  const appUrlValue = env.WBD_OIDC_PUBLIC_APP_URL?.trim();
  if (providers.length && !appUrlValue)
    throw new Error("Set WBD_OIDC_PUBLIC_APP_URL to use WBD_OIDC_PROVIDERS");

  const passwordLogin = parseFlag(env, "WBD_PASSWORD_LOGIN", true);
  if (!passwordLogin && !providers.length && !googleConfigured)
    throw new Error(
      "WBD_PASSWORD_LOGIN=false needs Google or an OIDC provider to sign in with",
    );

  return {
    appUrl: appUrlValue
      ? parsePublicAppUrl(appUrlValue, "WBD_OIDC_PUBLIC_APP_URL")
      : null,
    providers,
    passwordLogin,
  };
}
