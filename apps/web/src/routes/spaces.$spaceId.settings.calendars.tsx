import { createFileRoute, redirect } from "@tanstack/react-router";
import { CalendarSection } from "@/components/SpaceSettings/CalendarSection";
import { isDemoMode } from "@/lib/demoMode";
import { queryClient } from "@/lib/query";
import { trpc } from "@/lib/trpc";

export const Route = createFileRoute("/spaces/$spaceId/settings/calendars")({
  beforeLoad: ({ params }) => {
    if (isDemoMode()) {
      throw redirect({ to: "/spaces/$spaceId/settings/general", params });
    }
  },
  // The page shows its own error, so a failed load still renders it.
  loader: ({ params: { spaceId } }) =>
    queryClient
      .ensureQueryData(trpc.calendars.list.queryOptions({ spaceId }))
      .catch(() => undefined),
  component: CalendarSection,
});
