import {
  redactGoogleAuthUrl,
  redactGoogleAuthRequest,
  redactGoogleAuthSpanData,
} from "./google/privacy";
import * as Sentry from "@sentry/bun";
import type { FastifyInstance, FastifyRequest } from "fastify";

type SentryEnvironment = Readonly<Record<string, string | undefined>>;

export interface SentryConfig {
  dsn: string;
  environment?: string;
  release?: string;
  tracesSampleRate: number;
  debug: boolean;
}

function nonEmpty(value: string | undefined) {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function tracesSampleRate(value: string | undefined) {
  const configured = nonEmpty(value);
  if (configured === undefined) return 0.1;

  const rate = Number(configured);
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new Error(
      "WBD_SENTRY_TRACES_SAMPLE_RATE must be a number from 0 to 1",
    );
  }
  return rate;
}

export function getSentryConfig(
  env: SentryEnvironment,
): SentryConfig | undefined {
  const dsn = nonEmpty(env.WBD_SENTRY_DSN);
  if (!dsn) return undefined;

  return {
    dsn,
    environment: nonEmpty(env.WBD_SENTRY_ENVIRONMENT),
    release: nonEmpty(env.WBD_SENTRY_RELEASE),
    tracesSampleRate: tracesSampleRate(env.WBD_SENTRY_TRACES_SAMPLE_RATE),
    debug: nonEmpty(env.WBD_SENTRY_DEBUG) === "true",
  };
}

const config = getSentryConfig(process.env);

if (config) {
  const { tracesSampleRate, ...baseConfig } = config;
  Sentry.init({
    ...baseConfig,
    dataCollection: {
      userInfo: false,
      httpBodies: [],
    },
    ...(tracesSampleRate > 0 ? { tracesSampleRate } : {}),
    enableLogs: true,
    beforeSend(event) {
      redactGoogleAuthRequest(event.request);
      return event;
    },
    beforeSendTransaction(event) {
      redactGoogleAuthRequest(event.request);
      redactGoogleAuthSpanData(event.contexts?.trace?.data, event.request?.url);
      for (const span of event.spans ?? []) redactGoogleAuthSpanData(span.data);
      return event;
    },
    beforeBreadcrumb(breadcrumb) {
      for (const key of ["url", "from", "to"]) {
        if (typeof breadcrumb.data?.[key] === "string")
          breadcrumb.data[key] = redactGoogleAuthUrl(breadcrumb.data[key]);
      }
      return breadcrumb;
    },
    integrations: [
      Sentry.fastifyIntegration(),
      Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] }),
    ],
  });

  const diagnostics = {
    service: "api",
    environment: config.environment ?? "unset",
    release: config.release ?? "unset",
    tracingEnabled: tracesSampleRate > 0,
    tracesSampleRate,
  };
  Sentry.logger.info("API Sentry initialized", diagnostics);
  console.info("Sentry initialized", diagnostics);
}

const requestScopes = new WeakMap<FastifyRequest, Sentry.Scope>();

export function setSentryRequestUser(
  request: FastifyRequest,
  id: string | null,
) {
  requestScopes.get(request)?.setUser(id ? { id } : null);
}

export function setupSentryErrorHandler(server: FastifyInstance) {
  if (!Sentry.isInitialized()) return;

  server.addHook("onRequest", (request, _reply, done) => {
    Sentry.withIsolationScope((scope) => {
      scope.setUser(null);
      requestScopes.set(request, scope);
      done();
    });
  });
  Sentry.setupFastifyErrorHandler(server, {
    shouldHandleError(error, request, reply) {
      const status =
        "statusCode" in error && typeof error.statusCode === "number"
          ? error.statusCode
          : reply.statusCode;
      if (status >= 400 && status < 500) return false;
      if (request.routeOptions?.url?.startsWith("/api/sync/v4/")) {
        return !(
          error.name === "DatabaseAccessDeniedError" ||
          error.name === "ResourceNotFoundError"
        );
      }
      return true;
    },
  });
}

export function captureException(error: unknown) {
  if (config) Sentry.captureException(error);
}

export async function closeSentry() {
  if (config) await Sentry.close(2_000);
}
