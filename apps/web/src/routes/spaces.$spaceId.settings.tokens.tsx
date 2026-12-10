import { createFileRoute } from "@tanstack/react-router";
import { TokenSection } from "@/components/SpaceSettings/TokenSection";
import { queryClient } from "@/lib/query";
import { trpc } from "@/lib/trpc";

export const Route = createFileRoute("/spaces/$spaceId/settings/tokens")({
  // The page shows its own error, so a failed load still renders it.
  loader: () =>
    queryClient
      .ensureQueryData(trpc.listTokens.queryOptions())
      .catch(() => undefined),
  component: TokenSection,
});
