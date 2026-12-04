import { selectAsync } from "@will-be-done/hyperdb";
import { backgroundAttachmentIds } from "@will-be-done/slices/space";
import { type getSpaceDatabase } from "./databaseAccess";
import { BadRequestError } from "./errors";

type SpaceDatabase = Awaited<ReturnType<typeof getSpaceDatabase>>;

// Each surface's background image ID, or null, by the owner IDs passed in.
export async function backgroundIdsOf(
  db: SpaceDatabase,
  ids: string[],
  parentIdOf: (id: string) => string,
) {
  const byParentId = await selectAsync(db, {
    selector: backgroundAttachmentIds,
    args: { parentIds: ids.map(parentIdOf) },
  });
  return (id: string) => byParentId[parentIdOf(id)] ?? null;
}

// The slices throw this for a background that isn't an image attachment.
export async function withBackgroundCheck<T>(run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "Background must be an image attachment"
    ) {
      throw new BadRequestError(error.message);
    }
    throw error;
  }
}
