import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { StandalonePage } from "@/components/Layout/StandalonePage";
import { authUtils } from "@/lib/auth";
import {
  getOpenedGuestToken,
  guestSpaceOf,
  rememberGuestLink,
} from "@/lib/guestAccess";
import { trpcClient } from "@/lib/trpc";

export const Route = createFileRoute("/shared")({
  loader: async () => {
    const token = getOpenedGuestToken();
    if (!token) return;
    const link = await trpcClient.sharing.previewPublicLink
      .query({ token })
      .catch((error: unknown) => {
        // Offline, a link opened before still opens its local copy.
        const spaceId = guestSpaceOf(token);
        if (!spaceId) throw error;
        return { spaceId, spaceName: null };
      });
    if (!link) return;
    rememberGuestLink(link.spaceId, token);
    if (link.spaceName)
      authUtils.setSpaceNames([
        { spaceId: link.spaceId, name: link.spaceName },
      ]);
    throw redirect({
      to: "/spaces/$spaceId/dates",
      params: { spaceId: link.spaceId },
      replace: true,
    });
  },
  component: () => (
    <LinkProblem>
      It was turned off, or replaced with a new one. Ask whoever shared it for
      the current link.
    </LinkProblem>
  ),
  errorComponent: ({ error, reset }) => (
    <LinkProblem>
      Couldn't open it: {error.message}{" "}
      <button className="text-blue-400" onClick={reset}>
        Try again
      </button>
    </LinkProblem>
  ),
});

function LinkProblem({ children }: { children: React.ReactNode }) {
  return (
    <StandalonePage>
      <div className="mx-auto mt-16 max-w-md space-y-5 rounded-lg bg-white/[0.03] p-8 text-sm text-slate-300 ring-1 ring-white/[0.06]">
        <h1 className="text-2xl font-bold text-white">
          This link doesn't work
        </h1>
        <p role="alert">{children}</p>
        <Link className="inline-block text-blue-400" to="/">
          Go to Will Be Done
        </Link>
      </div>
    </StandalonePage>
  );
}
