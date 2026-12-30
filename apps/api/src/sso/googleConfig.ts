import { parsePublicAppUrl } from "./config";

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  appUrl: string;
}

const hostedAppUrls = [
  "https://app.will-be-done.app",
  "https://app2.will-be-done.app",
];

export function resolveGoogleAppUrl(
  config: GoogleConfig,
  origin = config.appUrl,
) {
  const allowed = hostedAppUrls.includes(config.appUrl)
    ? hostedAppUrls
    : [config.appUrl];
  if (!allowed.includes(origin))
    throw new Error("Unsupported Google sign-in origin");
  return origin;
}

export function parseGoogleConfig(env: {
  WBD_GOOGLE_CLIENT_ID?: string;
  WBD_GOOGLE_CLIENT_SECRET?: string;
  WBD_GOOGLE_PUBLIC_APP_URL?: string;
}): GoogleConfig | null {
  const clientId = env.WBD_GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.WBD_GOOGLE_CLIENT_SECRET?.trim();
  const appUrl = env.WBD_GOOGLE_PUBLIC_APP_URL?.trim();
  if (!clientId && !clientSecret && !appUrl) return null;
  if (!clientId || !clientSecret || !appUrl) {
    throw new Error(
      "Set WBD_GOOGLE_CLIENT_ID, WBD_GOOGLE_CLIENT_SECRET, and WBD_GOOGLE_PUBLIC_APP_URL together",
    );
  }
  return {
    clientId,
    clientSecret,
    appUrl: parsePublicAppUrl(appUrl, "WBD_GOOGLE_PUBLIC_APP_URL"),
  };
}
