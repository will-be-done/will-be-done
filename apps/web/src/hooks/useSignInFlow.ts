import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  Cause,
  Effect,
  Exit,
  Fiber,
  Layer,
  ManagedRuntime,
  Queue,
  Stream,
} from "effect";
import { trpcClient } from "@/lib/trpc";
import { authUtils } from "@/lib/auth";
import {
  captureWebAnalytics,
  identifyWebAnalyticsUser,
  type GoogleAuthSource,
} from "@/lib/analytics";
import {
  cancelActiveFlow,
  SignInApi,
  SignInFlowError,
  nativeSignIn,
  runSignInFlow,
  signInFailed,
  type ActiveSignInFlow,
  type AuthProvider,
} from "@/lib/signInFlow";
import { queryClient } from "@/lib/query";
import { AuthSessionLive, PageEventsLive } from "@/services/browserLive";

const signInApi = (provider: AuthProvider) => {
  const call = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) =>
        new SignInFlowError({
          reason: "request_failed",
          message:
            cause instanceof Error ? cause.message : signInFailed(provider),
        }),
    });
  const id = { provider: provider.id };
  return Layer.succeed(SignInApi, {
    begin: (intent, desktop) =>
      call(() =>
        intent === "link"
          ? trpcClient.signIn.beginLink.mutate({ ...id, desktop })
          : trpcClient.signIn.beginSignIn.mutate({ ...id, desktop }),
      ),
    poll: (proof) =>
      call(() => trpcClient.signIn.poll.mutate({ ...proof, ...id })),
    completeSignIn: (proof) =>
      call(() => trpcClient.signIn.completeSignIn.mutate({ ...proof, ...id })),
    completeLink: (proof) =>
      Effect.asVoid(
        call(() => trpcClient.signIn.completeLink.mutate({ ...proof, ...id })),
      ),
    cancel: (flow) =>
      Effect.forEach(
        [
          call(() => trpcClient.signIn.cancel.mutate({ ...flow, ...id })),
          call(async () =>
            (
              window.mobileShell ??
              window.desktopApi ??
              window.api
            )?.cancelGoogleAuth?.(flow.id),
          ),
        ],
        (request) => Effect.ignore(request),
        { concurrency: "unbounded", discard: true },
      ),
    completions: (flowId) =>
      typeof BroadcastChannel === "undefined"
        ? Stream.never
        : Stream.callback<void>((queue) =>
            Effect.acquireRelease(
              Effect.sync(() => {
                const channel = new BroadcastChannel(`wbd-auth-${flowId}`);
                channel.onmessage = (event: MessageEvent<unknown>) => {
                  if (event.data === "complete") {
                    Queue.offerUnsafe(queue, undefined);
                  }
                };
                return channel;
              }),
              (channel) => Effect.sync(() => channel.close()),
            ),
          ),
  });
};

const runtimes = new Map<string, ReturnType<typeof makeRuntime>>();
const makeRuntime = (provider: AuthProvider) =>
  ManagedRuntime.make(
    Layer.mergeAll(signInApi(provider), AuthSessionLive, PageEventsLive),
  );
const runtimeFor = (provider: AuthProvider) => {
  let runtime = runtimes.get(provider.id);
  if (!runtime) {
    runtime = makeRuntime(provider);
    runtimes.set(provider.id, runtime);
  }
  return runtime;
};

export function useSignInFlow(
  provider: AuthProvider,
  intent: "signin" | "link",
  source: GoogleAuthSource,
) {
  const signInRuntime = runtimeFor(provider);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [readyEmail, setReadyEmail] = useState<string | null>(null);
  const [error, setError] = useState("");
  const active = useRef<ActiveSignInFlow | null>(null);

  const cancel = useCallback(() => {
    const current = active.current;
    active.current = null;
    if (current) void signInRuntime.runPromise(cancelActiveFlow(current));
    setBusy(false);
    setReadyEmail(null);
  }, [signInRuntime]);

  useEffect(() => {
    let previous = authUtils.sessionId();
    const sessionChanged = () => {
      const next = authUtils.sessionId();
      if (previous !== next) cancel();
      previous = next;
    };
    const unsubscribe = authUtils.subscribe(sessionChanged);
    window.addEventListener("storage", sessionChanged);
    return () => {
      window.removeEventListener("storage", sessionChanged);
      unsubscribe();
      cancel();
    };
  }, [cancel]);

  async function start() {
    cancel();
    setError("");
    captureWebAnalytics({
      name: "google_auth_started",
      properties: { source, provider: provider.kind },
    });
    const desktop = nativeSignIn();
    const popup = desktop
      ? undefined
      : (window.open("about:blank", "_blank") ?? undefined);
    if (!desktop && !popup) {
      setError(
        `Allow popups to continue with ${provider.name}, then try again.`,
      );
      captureWebAnalytics({
        name: "google_auth_failed",
        properties: {
          source,
          provider: provider.kind,
          reason: "popup_blocked",
        },
      });
      return;
    }
    if (popup) popup.opener = null;
    const current: ActiveSignInFlow = { popup, session: authUtils.sessionId() };
    const fiber = signInRuntime.runFork(
      runSignInFlow(provider, intent, desktop, current),
    );
    current.fiber = fiber;
    active.current = current;
    setBusy(true);

    const exit = await Effect.runPromise(Fiber.await(fiber));
    if (active.current !== current) return;
    if (Exit.isSuccess(exit)) {
      const outcome = exit.value;
      if (outcome.type === "link-ready") {
        setReadyEmail(outcome.email);
        return;
      }
      if (authUtils.sessionId() !== current.session) {
        cancel();
        return;
      }
      active.current = null;
      queryClient.clear();
      authUtils.setSession(outcome);
      identifyWebAnalyticsUser(outcome.userId);
      setBusy(false);
      void navigate({ to: "/spaces" });
      return;
    }
    cancel();
    if (Cause.hasInterruptsOnly(exit.cause)) return;
    const failure = Cause.squash(exit.cause);
    captureWebAnalytics({
      name: "google_auth_failed",
      properties: {
        source,
        provider: provider.kind,
        reason:
          failure instanceof SignInFlowError
            ? failure.reason
            : "request_failed",
      },
    });
    setError(
      failure instanceof Error ? failure.message : signInFailed(provider),
    );
  }

  async function completeLink(password: string) {
    const current = active.current;
    if (!current?.flow || !readyEmail) return false;
    setError("");
    try {
      const flow = current.flow;
      await signInRuntime.runPromise(
        Effect.gen(function* () {
          const api = yield* SignInApi;
          yield* api.completeLink({
            id: flow.id,
            secret: flow.secret,
            completion: flow.completion,
            password,
          });
        }),
      );
      if (active.current !== current) return false;
      active.current = null;
      setBusy(false);
      setReadyEmail(null);
      return true;
    } catch (cause) {
      if (active.current === current)
        setError(
          cause instanceof Error
            ? cause.message
            : `Could not connect ${provider.name}.`,
        );
      return false;
    }
  }
  return {
    busy,
    readyEmail,
    error,
    start,
    cancel,
    completeLink,
  };
}
