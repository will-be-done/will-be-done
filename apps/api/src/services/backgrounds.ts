import { selectAsync } from "@will-be-done/hyperdb";
import {
  BackgroundOwnerNotFoundError,
  InvalidBackgroundError,
  backgroundAttachmentIds,
} from "@will-be-done/slices/space";
import { type getSpaceDatabase } from "./databaseAccess";
import { BadRequestError, ResourceNotFoundError } from "./errors";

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

// Maps the slices' background errors for a write to `resource`.
export async function withBackgroundCheck<T>(
  resource: string,
  run: () => Promise<T>,
) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof InvalidBackgroundError) {
      throw new BadRequestError(error.message);
    }
    if (error instanceof BackgroundOwnerNotFoundError) {
      throw new ResourceNotFoundError(resource);
    }
    throw error;
  }
}
