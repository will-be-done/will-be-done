import { getSpaceDatabase } from "../services/databaseAccess";
import { BadRequestError, ResourceNotFoundError } from "../services/errors";
import { generateDueRecurringTasks } from "../services/recurringTasks";
import { listUserSpaces } from "../services/spaces";

export type SpaceDatabase = Awaited<ReturnType<typeof getSpaceDatabase>>;

// Most accounts have one space, so spaceId is optional; with several, the
// error lists them so the model can retry without an extra tool call.
export async function openSpace(
  userId: string,
  spaceId: string | undefined,
): Promise<SpaceDatabase> {
  const spaces = await listUserSpaces({ userId });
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

  const db = await getSpaceDatabase(space.id, userId);
  try {
    await generateDueRecurringTasks(db);
  } catch (error) {
    console.error("Failed to generate recurring tasks", error);
  }
  return db;
}
