import { createFileRoute } from "@tanstack/react-router";
import { AgentSection } from "@/components/SpaceSettings/AgentSection";
import { TokenSection } from "@/components/SpaceSettings/TokenSection";
import { queryClient } from "@/lib/query";
import { trpc } from "@/lib/trpc";

function TokensPage() {
  return (
    <>
      <AgentSection />
      <TokenSection />
    </>
  );
}

export const Route = createFileRoute("/spaces/$spaceId/settings/tokens")({
  // The page shows its own errors, so a failed load still renders it.
  loader: () =>
    Promise.all([
      queryClient.ensureQueryData(trpc.listTokens.queryOptions()),
      queryClient.ensureQueryData(trpc.listAgents.queryOptions()),
    ]).catch(() => undefined),
  component: TokensPage,
});
