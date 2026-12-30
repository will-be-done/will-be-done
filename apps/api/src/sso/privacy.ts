// OAuth authorization codes and launch credentials must not enter telemetry.
function isSignInUrl(value: string): boolean {
  try {
    const { pathname } = new URL(value, "https://redaction.invalid");
    return (
      pathname.startsWith("/api/auth/google/") ||
      pathname.startsWith("/api/auth/oidc/")
    );
  } catch {
    return false;
  }
}

export function redactSignInUrl(value: string): string {
  if (!isSignInUrl(value)) return value;
  if (!/^https?:\/\//i.test(value)) return value.split(/[?#]/, 1)[0];
  const url = new URL(value);
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function redactSignInRequest(request?: {
  url?: string;
  query_string?: unknown;
  cookies?: unknown;
  headers?: Record<string, string>;
}) {
  if (!request?.url || !isSignInUrl(request.url)) return;
  request.url = redactSignInUrl(request.url);
  request.query_string = undefined;
  request.cookies = undefined;
  for (const key of Object.keys(request.headers ?? {})) {
    if (key.toLowerCase() === "cookie") delete request.headers![key];
  }
}

export function redactSignInSpanData(
  data?: Record<string, unknown>,
  requestUrl?: string,
) {
  if (!data) return;
  const urlKeys = [
    "url.full",
    "http.url",
    "http.target",
    "url.path",
    "http.route",
  ];
  if (
    !(requestUrl && isSignInUrl(requestUrl)) &&
    !urlKeys.some(
      (key) => typeof data[key] === "string" && isSignInUrl(data[key]),
    )
  )
    return;
  for (const key of urlKeys) {
    if (typeof data[key] === "string") {
      const value = data[key];
      data[key] = /^[a-z][a-z\d+.-]*:/i.test(value)
        ? redactSignInUrl(value)
        : value.split(/[?#]/, 1)[0];
    }
  }
  delete data["url.query"];
}
