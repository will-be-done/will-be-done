import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Mail } from "lucide-react";
import { roleLabels, showJoinedSpace } from "@/lib/spaceSharing";
import { useTRPC } from "@/lib/trpc";

// Invites sent to the signed-in user's address, for people who skip the email.
export function PendingInvites() {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const invites = useQuery(trpc.sharing.myInvites.queryOptions());
  const accept = useMutation(
    trpc.sharing.acceptInvite.mutationOptions({
      onSuccess: async (space) => {
        // The server consumed the invite even if the local list write fails.
        try {
          await showJoinedSpace(space);
        } finally {
          void invites.refetch();
        }
        await navigate({
          to: "/spaces/$spaceId/dates",
          params: { spaceId: space.spaceId },
        });
      },
    }),
  );
  const decline = useMutation(
    trpc.sharing.declineInvite.mutationOptions({
      onSuccess: () => invites.refetch(),
    }),
  );

  const error = accept.error ?? decline.error;
  if (invites.isError)
    return (
      <p role="alert" className="mb-8 text-[13px] text-red-400">
        Couldn't load your invitations: {invites.error.message}{" "}
        <button
          className="cursor-pointer underline"
          onClick={() => void invites.refetch()}
        >
          Try again
        </button>
      </p>
    );
  if (!invites.data?.length) return null;

  return (
    <section className="mb-8 space-y-3">
      <h2 className="text-[13px] font-medium text-slate-400">Invitations</h2>
      {invites.data.map((invite) => (
        <div
          key={invite.id}
          className="flex flex-col gap-3 rounded-lg bg-blue-500/[0.06] p-4 ring-1 ring-blue-400/20 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex min-w-0 items-center gap-3">
            <Mail className="h-4 w-4 shrink-0 text-blue-300" aria-hidden />
            <p className="min-w-0 text-[14px] text-slate-300">
              <span className="font-medium text-white">
                {invite.inviterEmail ?? "Someone"}
              </span>{" "}
              invited you to{" "}
              <span className="font-medium text-white">{invite.spaceName}</span>{" "}
              as {roleLabels[invite.role].toLowerCase()}
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <button
              className="cursor-pointer rounded-lg bg-blue-500 px-3 py-2 text-[13px] font-semibold text-white hover:bg-blue-400 disabled:opacity-50"
              disabled={accept.isPending}
              onClick={() => {
                decline.reset();
                accept.mutate({ inviteId: invite.id });
              }}
            >
              Join
            </button>
            <button
              className="cursor-pointer rounded-lg bg-white/[0.05] px-3 py-2 text-[13px] text-slate-300 ring-1 ring-white/[0.08] hover:bg-white/[0.08] disabled:opacity-50"
              disabled={decline.isPending}
              onClick={() => {
                accept.reset();
                decline.mutate({ inviteId: invite.id });
              }}
            >
              Decline
            </button>
          </div>
        </div>
      ))}
      {error && (
        <p role="alert" className="text-[13px] text-red-400">
          {error.message}
        </p>
      )}
    </section>
  );
}
