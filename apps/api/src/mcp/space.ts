import {
  asyncDispatch,
  selectAsync,
  type HyperDB,
} from "@will-be-done/hyperdb";
import {
  agentProfileById,
  recordAgentProfile,
} from "@will-be-done/slices/space";
import { currentUserTrait } from "@will-be-done/slices/traits";
import { canWrite } from "@will-be-done/slices/user";
import { spaceDBConfig } from "../db/configs";
import { getHyperDB } from "../db/db";
import { recordMemberProfileIfChanged } from "../sharing/memberProfiles";
import { getSpaceRole, SpaceReadOnlyError } from "../services/databaseAccess";
import { BadRequestError, ResourceNotFoundError } from "../services/errors";
import { generateDueRecurringTasks } from "../services/recurringTasks";
import { listUserSpaces } from "../services/spaces";

export interface McpCaller {
  user: { id: string; email: string };
  agent: { id: string; name: string };
}

export type SpaceDatabase = HyperDB;

// Runs on every MCP call, so an unchanged name only reads.
async function recordAgentProfileIfChanged(
  db: HyperDB,
  { user, agent }: McpCaller,
) {
  const current = await selectAsync(db, {
    selector: agentProfileById,
    args: { agentId: agent.id },
  });
  if (current?.name === agent.name && current.userId === user.id) return;
  await asyncDispatch(
    db,
    recordAgentProfile({
      agentId: agent.id,
      userId: user.id,
      name: agent.name,
    }),
  );
}

// Most accounts have one space, so spaceId is optional; with several, the
// error lists them so the model can retry without an extra tool call.
export async function openSpace(
  caller: McpCaller,
  spaceId: string | undefined,
  write: boolean,
): Promise<SpaceDatabase> {
  const spaces = await listUserSpaces({ userId: caller.user.id });
  const space = spaceId
    ? spaces.find((candidate) => candidate.id === spaceId)
    : spaces.length === 1
      ? spaces[0]
      : undefined;
  if (!space) {
    if (spaceId) throw new ResourceNotFoundError("Space");
    throw new BadRequestError(
      spaces.length === 0
        ? "This account has no spaces"
        : `Pass spaceId. This account has several spaces: ${spaces
            .map((s) => `${s.name} (${s.id})`)
            .join(", ")}`,
    );
  }

  // The main DB's role is the authority; the listed role is only a copy.
  const role = await getSpaceRole(space.id, caller.user.id);
  if (write && !canWrite(role)) throw new SpaceReadOnlyError();

  const { db } = await getHyperDB(spaceDBConfig(space.id));
  await recordMemberProfileIfChanged(db, caller.user);
  await recordAgentProfileIfChanged(db, caller);
  // A viewer can't write the tasks a recurrence check would generate.
  // Generated tasks keep their template's creator, so no user trait.
  if (canWrite(role)) {
    try {
      await generateDueRecurringTasks(db);
    } catch (error) {
      console.error("Failed to generate recurring tasks", error);
    }
  }
  return db.withTraits(currentUserTrait(caller.user.id, caller.agent.id));
}
