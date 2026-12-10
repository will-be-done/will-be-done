import { Cause, Data, Match, Option } from "effect";
import { SYNC_CLIENT_CURSOR_ADVANCED } from "@will-be-done/slices/common";

export class SyncHttpError extends Data.TaggedError("SyncHttpError")<{
  readonly status: number;
  readonly body: string;
}> {}

export class SyncNetworkError extends Data.TaggedError("SyncNetworkError")<{
  readonly cause: unknown;
}> {}

export class SyncTimeoutError extends Data.TaggedError("SyncTimeoutError")<{
  readonly request: string;
  readonly timeoutMs: number;
}> {}

export class SyncProtocolError extends Data.TaggedError("SyncProtocolError")<{
  readonly reason: string;
}> {}

export class SyncStorageError extends Data.TaggedError("SyncStorageError")<{
  readonly cause: unknown;
}> {}

export type SyncError =
  | SyncHttpError
  | SyncNetworkError
  | SyncTimeoutError
  | SyncProtocolError
  | SyncStorageError;

const retryMessage = "Sync could not finish. It will retry automatically.";

const syncErrorMessage = Match.type<SyncError>().pipe(
  Match.tagsExhaustive({
    SyncHttpError: ({ status, body }) =>
      responseCode(body) === "SPACE_READ_ONLY"
        ? "You can only view this space, so changes made here can't be saved."
        : status === 403
          ? "You no longer have access to this space."
          : status === 401
            ? "Sign in again to resume syncing."
            : `The server could not complete sync (${status}).`,
    SyncNetworkError: () =>
      "Could not reach the server. Sync will retry automatically.",
    SyncTimeoutError: () => retryMessage,
    SyncProtocolError: () => retryMessage,
    SyncStorageError: () => retryMessage,
  }),
);

export const syncFailureMessage = (cause: Cause.Cause<SyncError>) =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => retryMessage,
    onSome: syncErrorMessage,
  });

const errorText = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

const syncErrorDetail = Match.type<SyncError>().pipe(
  Match.tagsExhaustive({
    SyncHttpError: ({ status, body }) =>
      `server responded ${status}: ${body.slice(0, 500)}`,
    SyncNetworkError: ({ cause }) => `network error: ${errorText(cause)}`,
    SyncTimeoutError: ({ request, timeoutMs }) =>
      `${request} timed out after ${timeoutMs}ms`,
    SyncProtocolError: ({ reason }) => `unexpected response: ${reason}`,
    SyncStorageError: ({ cause }) =>
      `local database error: ${errorText(cause)}`,
  }),
);

export const syncFailureDetail = (cause: Cause.Cause<SyncError>) =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => "unexpected defect",
    onSome: syncErrorDetail,
  });

const responseCode = (body: string) => {
  try {
    const parsed = JSON.parse(body) as { code?: unknown };
    return typeof parsed.code === "string" ? parsed.code : undefined;
  } catch {
    return undefined;
  }
};

export const shouldRestartFrozenUpload = (
  resumingUpload: boolean,
  error: SyncError,
) =>
  error._tag === "SyncHttpError" &&
  ((resumingUpload && error.status === 404) ||
    (error.status === 409 &&
      responseCode(error.body) === SYNC_CLIENT_CURSOR_ADVANCED));
