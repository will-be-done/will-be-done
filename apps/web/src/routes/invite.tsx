import { useEffect, useSyncExternalStore } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { StandalonePage } from "@/components/Layout/StandalonePage";
import { authUtils } from "@/lib/auth";
import {
  clearPendingInviteToken,
  getPendingInviteToken,
} from "@/lib/pendingInvite";
import {
  roleDescriptions,
  roleLabels,
  showJoinedSpace,
} from "@/lib/spaceSharing";
import { useTRPC } from "@/lib/trpc";
import { SensitiveEmail } from "@/components/Sensitive/Sensitive";

export const Route = createFileRoute("/invite")({
  component: InvitePage,
});

const primaryButton =
  "inline-flex w-full cursor-pointer items-center justify-center rounded-lg bg-blue-500 px-5 py-3 font-semibold text-white hover:bg-blue-400 disabled:opacity-50";
const secondaryButton =
  "inline-flex w-full cursor-pointer items-center justify-center rounded-lg bg-white/[0.05] px-5 py-3 font-medium text-slate-200 ring-1 ring-white/[0.08] hover:bg-white/[0.08]";

function InvitePage() {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const token = getPendingInviteToken();
  useSyncExternalStore(authUtils.subscribe, authUtils.getSnapshot);
  const signedIn = authUtils.isAuthenticated() && !!authUtils.getUserId();

  const preview = useQuery(
    trpc.sharing.previewInvite.queryOptions(
      { token: token ?? "" },
      { enabled: !!token, retry: false },
    ),
  );
  const invalid = !token || (preview.isSuccess && preview.data === null);
  const account = useQuery(
    trpc.getAccount.queryOptions(undefined, { enabled: signedIn }),
  );
  const wrongAccount =
    !!preview.data &&
    !!account.data &&
    account.data.email.trim().toLowerCase() !== preview.data.email;

  // Otherwise every visit to the spaces list would come back here.
  useEffect(() => {
    if (invalid) clearPendingInviteToken();
  }, [invalid]);

  const accept = useMutation(
    trpc.sharing.acceptInvite.mutationOptions({
      onSuccess: async (space) => {
        clearPendingInviteToken();
        await showJoinedSpace(space);
        await navigate({
          to: "/spaces/$spaceId/dates",
          params: { spaceId: space.spaceId },
        });
      },
    }),
  );

  const decline = () => {
    clearPendingInviteToken();
    void navigate({ to: signedIn ? "/spaces" : "/login" });
  };

  const invite = preview.data;

  return (
    <StandalonePage>
      <div className="mx-auto mt-16 max-w-md space-y-5 rounded-lg bg-white/[0.03] p-8 text-sm text-slate-300 ring-1 ring-white/[0.06]">
        {invalid ? (
          <>
            <h1 className="text-2xl font-bold text-white">
              This invite can't be used
            </h1>
            <p role="alert">
              It was already used, revoked, or has expired. Ask the person who
              invited you for a new link.
            </p>
            <Link className="inline-block text-blue-400" to="/spaces">
              Go to your spaces
            </Link>
          </>
        ) : preview.isError ? (
          <div className="space-y-2">
            <p role="alert">
              Couldn't load the invite: {preview.error.message}
            </p>
            <button
              className={primaryButton}
              disabled={preview.isFetching}
              onClick={() => void preview.refetch()}
            >
              Try again
            </button>
            <button className={secondaryButton} onClick={decline}>
              Not now
            </button>
          </div>
        ) : !invite ? (
          <p role="status">Loading invite…</p>
        ) : (
          <>
            <h1 className="text-2xl font-bold text-white">
              Join “{invite.spaceName}”
            </h1>
            <p>
              {invite.inviterEmail ?? "Someone"} invited you to this space as{" "}
              <span className="font-medium text-white">
                {roleLabels[invite.role].toLowerCase()}
              </span>
              : {roleDescriptions[invite.role].toLowerCase()}.
            </p>
            {signedIn && wrongAccount ? (
              <div className="space-y-2">
                <p role="alert">
                  The invite was sent to <SensitiveEmail email={invite.email} />
                  , but you're signed in as{" "}
                  <SensitiveEmail email={account.data?.email ?? ""} />. Sign in
                  with <SensitiveEmail email={invite.email} /> to join.
                </p>
                <button
                  className={primaryButton}
                  onClick={() => authUtils.signOut()}
                >
                  Sign out
                </button>
                <button className={secondaryButton} onClick={decline}>
                  Not now
                </button>
              </div>
            ) : signedIn ? (
              <div className="space-y-2">
                <button
                  className={primaryButton}
                  disabled={accept.isPending}
                  onClick={() => token && accept.mutate({ token })}
                >
                  {accept.isPending ? "Joining…" : "Join space"}
                </button>
                <button className={secondaryButton} onClick={decline}>
                  Not now
                </button>
                {accept.error && <p role="alert">{accept.error.message}</p>}
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-slate-400">
                  Sign in or create an account with{" "}
                  <SensitiveEmail email={invite.email} /> to join.
                </p>
                <Link className={primaryButton} to="/signup">
                  Create an account
                </Link>
                <Link className={secondaryButton} to="/login">
                  I already have an account
                </Link>
              </div>
            )}
          </>
        )}
      </div>
    </StandalonePage>
  );
}
