import {
  Clock,
  Context,
  Data,
  Effect,
  Fiber,
  Queue,
  Schedule,
  Stream,
} from "effect";
import { AuthSession, PageEvents } from "@/services/browser";

export type SignInFlow = {
  id: string;
  secret: string;
  expiresAt: number;
  completion?: string;
};

type SignInProof = { id: string; secret: string; completion?: string };

export type AuthProvider = {
  id: string;
  kind: "google" | "oidc";
  name: string;
};

export const signInFailed = (provider: AuthProvider) =>
  `${provider.name} sign-in failed. Please try again.`;

export class SignInFlowError extends Data.TaggedError("SignInFlowError")<{
  readonly reason: "google_error" | "expired" | "request_failed";
  readonly message: string;
}> {}

export class SignInApi extends Context.Service<
  SignInApi,
  {
    readonly begin: (
      intent: "signin" | "link",
      desktop: boolean,
    ) => Effect.Effect<SignInFlow & { launchUrl: string }, SignInFlowError>;
    readonly poll: (proof: SignInProof) => Effect.Effect<
      {
        status: "pending" | "ready" | "error";
        email: string | null;
        error: string | null;
      },
      SignInFlowError
    >;
    readonly completeSignIn: (
      proof: SignInProof,
    ) => Effect.Effect<{ token: string; userId: string }, SignInFlowError>;
    readonly completeLink: (
      proof: SignInProof & { password: string },
    ) => Effect.Effect<void, SignInFlowError>;
    // Closes the flow on the server and stops a desktop browser hand-off.
    readonly cancel: (flow: SignInFlow) => Effect.Effect<void>;
    // Emits when the popup reports that the provider returned to the app.
    readonly completions: (flowId: string) => Stream.Stream<void>;
  }
>()("@will-be-done/web/SignInApi") {}

export type ActiveSignInFlow = {
  fiber?: Fiber.Fiber<SignInFlowOutcome, SignInFlowError>;
  flow?: SignInFlow;
  popup?: Window;
  session: string;
};

export type SignInFlowOutcome =
  | { type: "link-ready"; email: string | null }
  | { type: "signed-in"; token: string; userId: string };

const POLL_INTERVAL_MS = 2000;
const MAX_CONSECUTIVE_POLL_FAILURES = 3;
// The desktop or iOS app, which opens the provider outside the web view and
// returns the code from its loopback listener.
export type NativeSignIn = {
  runGoogleAuth?: (url: string) => Promise<string | null>;
  // Builds that accept OIDC launch URLs; older ones open only Google's.
  oidcSignIn?: boolean;
};

export const nativeSupports = (native: NativeSignIn, provider: AuthProvider) =>
  Boolean(
    native.runGoogleAuth && (provider.kind === "google" || native.oidcSignIn),
  );

export const nativeSignIn = (): NativeSignIn | undefined =>
  window.mobileShell ?? window.desktopApi ?? window.api;

export const runSignInFlow = (
  provider: AuthProvider,
  intent: "signin" | "link",
  desktop: NativeSignIn | undefined,
  current: ActiveSignInFlow,
) =>
  Effect.gen(function* () {
    const api = yield* SignInApi;
    const page = yield* PageEvents;
    const session = yield* AuthSession;
    // Interrupting before the flow id is recorded would leave it open on the server.
    const flow = yield* api.begin(intent, Boolean(desktop)).pipe(
      Effect.tap((flow) =>
        Effect.sync(() => {
          current.flow = flow;
        }),
      ),
      Effect.uninterruptible,
    );

    const pollWake = yield* Queue.dropping<void>(1);
    if (desktop) {
      const runGoogleAuth = desktop.runGoogleAuth;
      if (!runGoogleAuth || !nativeSupports(desktop, provider)) {
        return yield* new SignInFlowError({
          reason: "request_failed",
          message: `Update the app to continue with ${provider.name}.`,
        });
      }
      // Resolves once the browser returns to the app's loopback listener.
      const completion = yield* Effect.tryPromise({
        try: () => runGoogleAuth(flow.launchUrl),
        catch: (cause) =>
          new SignInFlowError({
            reason: "request_failed",
            message:
              cause instanceof Error ? cause.message : signInFailed(provider),
          }),
      });
      if (!completion) {
        // Without the returned code this flow can never become ready.
        const result = yield* api.poll({ id: flow.id, secret: flow.secret });
        return yield* new SignInFlowError({
          reason: "google_error",
          message: result.error ?? signInFailed(provider),
        });
      }
      flow.completion = completion;
    } else if (current.popup) {
      const popup = current.popup;
      // The notification only wakes polling. The server still verifies the
      // flow proof before returning a result or issuing credentials.
      yield* api.completions(flow.id).pipe(
        Stream.runForEach(() =>
          Effect.sync(() => {
            popup.close();
            page.focusWindow();
            Queue.offerUnsafe(pollWake, undefined);
          }),
        ),
        // Listen before navigating the popup, so its notice cannot be missed.
        Effect.forkScoped({ startImmediately: true }),
      );
      popup.location.href = flow.launchUrl;
    }

    const poll = api
      .poll({ id: flow.id, secret: flow.secret, completion: flow.completion })
      .pipe(
        Effect.retry({
          times: MAX_CONSECUTIVE_POLL_FAILURES - 1,
          schedule: Schedule.spaced(POLL_INTERVAL_MS),
        }),
      );
    while ((yield* Clock.currentTimeMillis) < flow.expiresAt) {
      const result = yield* poll;
      if (result.status === "error") {
        return yield* new SignInFlowError({
          reason: "google_error",
          message: result.error ?? signInFailed(provider),
        });
      }
      if (result.status === "ready") {
        current.popup?.close();
        // Another tab may have signed in or out while the user was away.
        if ((yield* session.id) !== current.session) {
          return yield* Effect.interrupt;
        }
        if (intent === "link") {
          return { type: "link-ready", email: result.email } as const;
        }
        const credentials = yield* api.completeSignIn({
          id: flow.id,
          secret: flow.secret,
          completion: flow.completion,
        });
        return { type: "signed-in", ...credentials } as const;
      }
      yield* Effect.raceFirst(
        Effect.sleep(POLL_INTERVAL_MS),
        Queue.take(pollWake),
      );
    }
    return yield* new SignInFlowError({
      reason: "expired",
      message: `${provider.name} sign-in expired. Please try again.`,
    });
  }).pipe(Effect.scoped);

// Waits for an in-flight begin request so its flow is cancelled too.
export const cancelActiveFlow = (current: ActiveSignInFlow) =>
  Effect.gen(function* () {
    current.popup?.close();
    if (current.fiber) yield* Fiber.interrupt(current.fiber);
    if (current.flow) yield* (yield* SignInApi).cancel(current.flow);
  });
