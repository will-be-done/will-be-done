import { createFileRoute, redirect } from "@tanstack/react-router";
import { MembersSection } from "@/components/SpaceSettings/MembersSection";
import { isDemoMode } from "@/lib/demoMode";

export const Route = createFileRoute("/spaces/$spaceId/settings/members")({
  beforeLoad: ({ params }) => {
    if (isDemoMode()) {
      throw redirect({ to: "/spaces/$spaceId/settings/general", params });
    }
  },
  component: MembersSection,
});
