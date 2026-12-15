import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import { agentProfiles, memberProfiles } from "@will-be-done/slices/space";
import { authUtils } from "@/lib/auth";

// Profiles sync with the space, so this works offline. Guests never receive
// them, so an empty list hides other members from a public link.
export function useCreatorLabel(createdBy: string | undefined) {
  const { data: profiles } = useAsyncSelector({
    selector: memberProfiles,
    args: {},
    defaultValue: [],
  });
  if (!createdBy) return null;
  if (createdBy === authUtils.getUserId()) return "You";
  if (profiles.length === 0) return null;
  return (
    profiles.find((profile) => profile.id === createdBy)?.email ??
    "Unknown member"
  );
}

export function useAgentLabel(createdByAgent: string | undefined) {
  const { data: agents } = useAsyncSelector({
    selector: agentProfiles,
    args: {},
    defaultValue: [],
  });
  if (!createdByAgent || agents.length === 0) return null;
  return (
    agents.find((agent) => agent.id === createdByAgent)?.name ?? "AI assistant"
  );
}
