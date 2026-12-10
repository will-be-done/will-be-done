import { createFileRoute, redirect } from "@tanstack/react-router";
import { SettingsLayout } from "@/components/SpaceSettings/SettingsLayout";

export const Route = createFileRoute("/spaces/$spaceId/settings")({
  beforeLoad: async ({ context, params }) => {
    // A guest has no account to keep settings for.
    if ((await context.spacePromise).guest)
      throw redirect({ to: "/spaces/$spaceId/dates", params });
  },
  component: SettingsLayout,
});
