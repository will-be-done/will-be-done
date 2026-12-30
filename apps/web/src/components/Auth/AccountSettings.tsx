import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, KeyRound, Mail } from "lucide-react";
import { ProviderMark } from "./SignInProviders";
import { ChangeEmailForm } from "./ChangeEmailForm";
import { useTRPC } from "@/lib/trpc";
import { useSignInFlow } from "@/hooks/useSignInFlow";
import { SensitiveEmail } from "@/components/Sensitive/Sensitive";
import {
  nativeSignIn,
  nativeSupports,
  type AuthProvider,
} from "@/lib/signInFlow";

const button =
  "inline-flex min-h-11 cursor-pointer items-center justify-center rounded-lg bg-white/[0.05] px-4 py-2.5 text-[13px] font-medium text-slate-200 ring-1 ring-white/10 transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-400 disabled:cursor-not-allowed disabled:opacity-50";
const card =
  "space-y-4 rounded-lg bg-white/[0.03] p-5 ring-1 ring-white/[0.06] sm:p-6";
const input =
  "mt-2 block min-h-11 w-full rounded-lg bg-white/[0.05] px-3 py-2 text-white ring-1 ring-white/10 outline-none focus:ring-2 focus:ring-blue-400";

type Account = {
  email: string;
  emailVerifiedAt: string | null;
  hasPassword: boolean;
};

function ProviderCard({
  provider,
  user,
  connectedEmail,
  passwordLogin,
  otherSignIn,
  onMessage,
  onChange,
}: {
  provider: AuthProvider;
  user: Account;
  connectedEmail: string | null;
  passwordLogin: boolean;
  // Another configured provider is connected, so this one can go.
  otherSignIn: boolean;
  onMessage: (message: string) => void;
  onChange: () => Promise<unknown>;
}) {
  const trpc = useTRPC();
  const flow = useSignInFlow(provider, "link", "account_settings");
  const disconnect = useMutation(trpc.signIn.disconnect.mutationOptions());
  const [password, setPassword] = useState("");
  const [passwordRequested, setPasswordRequested] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const passwordInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (passwordRequested) passwordInput.current?.focus();
  }, [passwordRequested]);
  const { name } = provider;
  const native = nativeSignIn();
  const blockedDisconnect = connectedEmail
    ? passwordLogin
      ? !user.emailVerifiedAt &&
        `Confirm your app email before disconnecting ${name}.`
      : !otherSignIn &&
        `Connect another sign-in provider before disconnecting ${name}.`
    : false;
  return (
    <div className={card}>
      <div className="flex items-center gap-3">
        <ProviderMark provider={provider} />
        <h2 className="font-semibold text-white">{name}</h2>
      </div>
      <p className="break-all text-slate-400">
        {connectedEmail ? (
          <>
            Connected as <SensitiveEmail email={connectedEmail} />
          </>
        ) : (
          `Connect ${name} to sign in to this account.`
        )}
      </p>
      {!connectedEmail && native && !nativeSupports(native, provider) && (
        <p className="text-slate-400">Update the app to connect {name}.</p>
      )}
      {flow.busy && !flow.readyEmail && (
        <p role="status">Choose your {name} account in your browser.</p>
      )}
      {flow.readyEmail && (
        <p>
          Connect{" "}
          <strong className="break-all">
            <SensitiveEmail email={flow.readyEmail} />
          </strong>{" "}
          to{" "}
          <strong className="break-all">
            <SensitiveEmail email={user.email} />
          </strong>
          ? Your app email stays the same.
        </p>
      )}
      {/* Without a password there is nothing to confirm a disconnect with. */}
      {(!connectedEmail || user.hasPassword) && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!passwordRequested) {
              onMessage("");
              setPasswordRequested(true);
              return;
            }
            if (!connectedEmail && !flow.readyEmail) {
              onMessage("");
              void flow.start();
              return;
            }
            void (async () => {
              setSubmitting(true);
              onMessage("");
              try {
                if (flow.readyEmail) {
                  if (!(await flow.completeLink(password))) return;
                  onMessage(
                    `${name} is connected. You can now sign in with it.`,
                  );
                } else {
                  await disconnect.mutateAsync({
                    provider: provider.id,
                    password,
                  });
                  onMessage(`${name} is disconnected.`);
                }
                setPassword("");
                setPasswordRequested(false);
                await onChange();
              } catch {
                /* The mutation displays its error below. */
              } finally {
                setSubmitting(false);
              }
            })();
          }}
          className="space-y-3"
        >
          {passwordRequested && (
            <label className="block">
              Password is required to proceed
              <input
                ref={passwordInput}
                type="password"
                autoComplete="current-password"
                required
                minLength={8}
                maxLength={1024}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className={input}
              />
            </label>
          )}
          <button
            className={button}
            disabled={
              submitting ||
              !user.hasPassword ||
              (flow.busy && !flow.readyEmail) ||
              Boolean(blockedDisconnect) ||
              Boolean(
                !connectedEmail && native && !nativeSupports(native, provider),
              )
            }
          >
            {submitting
              ? "Saving…"
              : flow.readyEmail
                ? "Confirm connection"
                : connectedEmail
                  ? `Disconnect ${name}`
                  : `Connect ${name}`}
          </button>
        </form>
      )}
      {flow.busy && (
        <button
          className={button}
          disabled={submitting}
          onClick={() => {
            flow.cancel();
            setPassword("");
            setPasswordRequested(false);
          }}
        >
          Cancel connection
        </button>
      )}
      {blockedDisconnect && (
        <p className="text-slate-400">{blockedDisconnect}</p>
      )}
      {[flow.error, disconnect.error?.message].filter(Boolean).map((error) => (
        <p role="alert" key={error} className="text-red-300">
          {error}
        </p>
      ))}
    </div>
  );
}

// On servers without password sign-in, a password only confirms changes to
// sign-in providers, so it is set here instead of through email.
function SetPasswordForm({
  onMessage,
  onChange,
}: {
  onMessage: (message: string) => void;
  onChange: () => Promise<unknown>;
}) {
  const trpc = useTRPC();
  const save = useMutation(trpc.setConfirmationPassword.mutationOptions());
  const [password, setPassword] = useState("");
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(
          { password },
          {
            onSuccess: () => {
              setPassword("");
              onMessage("Your password is set.");
              void onChange();
            },
          },
        );
      }}
    >
      <label className="block">
        New password
        <input
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={1024}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className={input}
        />
      </label>
      <button className={button} disabled={save.isPending}>
        Set password
      </button>
      {save.error && (
        <p role="alert" className="text-red-300">
          {save.error.message}
        </p>
      )}
    </form>
  );
}

export function AccountSettings() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const account = useQuery(trpc.getAccount.queryOptions());
  const config = useQuery(trpc.getAuthConfig.queryOptions());
  const [message, setMessage] = useState("");
  const [verifyCooldown, setVerifyCooldown] = useState(0);
  const [resetCooldown, setResetCooldown] = useState(0);
  useEffect(() => {
    const verifyTimer = setTimeout(
      () => setVerifyCooldown(0),
      Math.max(0, verifyCooldown - Date.now()),
    );
    const resetTimer = setTimeout(
      () => setResetCooldown(0),
      Math.max(0, resetCooldown - Date.now()),
    );
    return () => {
      clearTimeout(verifyTimer);
      clearTimeout(resetTimer);
    };
  }, [verifyCooldown, resetCooldown]);
  const verify = useMutation(trpc.requestEmailVerification.mutationOptions());
  const reset = useMutation(trpc.requestPasswordReset.mutationOptions());
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: trpc.getAccount.queryKey() });
  if (account.isPending)
    return (
      <p role="status" className="p-6">
        Loading your account…
      </p>
    );
  if (account.error)
    return (
      <p role="alert" className="p-6">
        {account.error.message}
      </p>
    );
  const user = account.data;
  const passwordLogin = config.data?.passwordLogin ?? true;
  const configured = config.data?.providers ?? [];
  const connected = (id: string) =>
    user.connections.find((row) => row.provider === id)?.email ?? null;
  // A connected Google stays listed after the server stops offering it, so it
  // can be dropped.
  const providers: AuthProvider[] = [
    ...configured,
    ...(connected("google") && !configured.some((row) => row.id === "google")
      ? [{ id: "google", kind: "google" as const, name: "Google" }]
      : []),
  ];
  return (
    <section
      aria-label="Account settings"
      className="space-y-4 text-sm text-slate-300"
    >
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Mail className="h-5 w-5 text-slate-400" aria-hidden="true" />
            <h2 className="font-semibold text-white">Email address</h2>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${user.emailVerifiedAt ? "bg-emerald-400/10 text-emerald-300" : "bg-amber-400/10 text-amber-200"}`}
          >
            {user.emailVerifiedAt && (
              <Check className="h-3 w-3" aria-hidden="true" />
            )}
            {user.emailVerifiedAt ? "Email confirmed" : "Email not confirmed"}
          </span>
        </div>
        <p className="break-all text-[15px] text-white">
          <SensitiveEmail email={user.email} />
        </p>
        <ChangeEmailForm
          confirmed={Boolean(user.emailVerifiedAt)}
          emailEnabled={Boolean(config.data?.emailEnabled)}
          hasPassword={user.hasPassword}
          buttonClass={button}
        />
        {!user.emailVerifiedAt && config.data?.emailEnabled && (
          <button
            className={button}
            disabled={verify.isPending || verifyCooldown > 0}
            onClick={() =>
              verify.mutate(undefined, {
                onSuccess: (result) => {
                  setVerifyCooldown(
                    Date.now() + result.retryAfterSeconds * 1000,
                  );
                  setMessage(
                    result.queued
                      ? "Check your inbox for an email confirmation link."
                      : "An email confirmation was recently requested. Please wait before trying again.",
                  );
                },
              })
            }
          >
            Send email confirmation
          </button>
        )}
      </div>
      {providers.map((provider) => (
        <ProviderCard
          key={provider.id}
          provider={provider}
          user={user}
          connectedEmail={connected(provider.id)}
          passwordLogin={passwordLogin}
          otherSignIn={configured.some(
            (row) => row.id !== provider.id && connected(row.id),
          )}
          onMessage={setMessage}
          onChange={refresh}
        />
      ))}
      {!user.hasPassword && (
        <div className={card}>
          <div className="flex items-center gap-3">
            <KeyRound className="h-5 w-5 text-slate-400" aria-hidden="true" />
            <h2 className="font-semibold text-white">Password</h2>
          </div>
          {passwordLogin ? (
            <>
              <p className="text-slate-400">
                Set a password through email recovery before disconnecting a
                sign-in provider.
              </p>
              {config.data?.emailEnabled ? (
                <button
                  className={button}
                  disabled={reset.isPending || resetCooldown > 0}
                  onClick={() =>
                    reset.mutate(
                      { email: user.email },
                      {
                        onSuccess: () => {
                          setResetCooldown(Date.now() + 60_000);
                          setMessage(
                            "Check your inbox for a link to set your password. This signs out your current sessions.",
                          );
                        },
                      },
                    )
                  }
                >
                  Email me a password setup link
                </button>
              ) : (
                <p className="text-slate-400">
                  Email recovery is not configured on this server. Keep your
                  sign-in provider connected to sign in.
                </p>
              )}
            </>
          ) : (
            <>
              <p className="text-slate-400">
                This server has no password sign-in. Set a password to confirm
                connecting or disconnecting sign-in providers. It can't be
                reset, so keep it somewhere safe.
              </p>
              <SetPasswordForm onMessage={setMessage} onChange={refresh} />
            </>
          )}
        </div>
      )}
      {message && (
        <p
          role="status"
          className="rounded-lg bg-blue-400/10 px-4 py-3 text-blue-200"
        >
          {message}
        </p>
      )}
      {[verify.error?.message, reset.error?.message]
        .filter(Boolean)
        .map((error) => (
          <p role="alert" key={error} className="text-red-300">
            {error}
          </p>
        ))}
    </section>
  );
}
