import { createFileRoute } from "@tanstack/react-router";
import { AppearanceSection } from "@/components/Appearance/AppearanceSection";

export const Route = createFileRoute("/spaces/$spaceId/settings/appearance")({
  component: AppearanceSection,
});
