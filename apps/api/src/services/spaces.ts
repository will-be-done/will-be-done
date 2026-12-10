import { asyncDispatch, selectAsync, type DB } from "@will-be-done/hyperdb";
import {
  createSpace,
  deleteSpace,
  getSpaceById,
  listSpaces,
  spaceRoleOf,
  type Space,
  type SpaceRole,
} from "@will-be-done/slices/user";
import { setDefaultBackgrounds } from "@will-be-done/slices/space";
import { userDBConfig } from "../db/configs";
import { isDailyBackgroundAvailable } from "../dailyBackground/dailyBackground";
import { getHyperDB, getMainHyperDB } from "../db/db";
import { deleteDb } from "../slices/dbSlice";
import { deleteOrLeaveSpace, renameSpace } from "../sharing/service";
import { getSpaceDatabase } from "./databaseAccess";

export interface PublicSpace {
  id: string;
  name: string;
  role: SpaceRole;
  createdAt: string;
  updatedAt: string;
}

async function getUserDatabase(userId: string) {
  return (await getHyperDB(userDBConfig(userId))).db;
}

function toPublicSpace(space: Space): PublicSpace {
  const { id, name, createdAt, updatedAt } = space;
  return { id, name, role: spaceRoleOf(space), createdAt, updatedAt };
}

export async function listUserSpaces({
  userId,
}: {
  userId: string;
}): Promise<PublicSpace[]> {
  const spaces = await selectAsync(await getUserDatabase(userId), {
    selector: listSpaces,
    args: {},
  });

  return spaces.map(toPublicSpace);
}

export async function getUserSpace({
  userId,
  spaceId,
}: {
  userId: string;
  spaceId: string;
}): Promise<PublicSpace | null> {
  const space = await selectAsync(await getUserDatabase(userId), {
    selector: getSpaceById,
    args: { id: spaceId },
  });
  return space ? toPublicSpace(space) : null;
}

export async function createUserSpace({
  userId,
  name,
  mainDB,
}: {
  userId: string;
  name: string;
  mainDB?: DB;
}): Promise<PublicSpace> {
  const resolvedMainDB = mainDB ?? (await getMainHyperDB());
  const userDB = await getUserDatabase(userId);
  const space = await asyncDispatch(userDB, createSpace({ name }));

  try {
    const spaceDB = await getSpaceDatabase(space.id, userId, resolvedMainDB);
    await asyncDispatch(
      spaceDB,
      setDefaultBackgrounds({
        timelineDaily: await isDailyBackgroundAvailable(resolvedMainDB),
      }),
    );
  } catch (error) {
    try {
      await asyncDispatch(userDB, deleteSpace({ id: space.id }));
    } catch (rollbackError) {
      console.error("Failed to roll back user space creation", rollbackError);
    }
    try {
      await asyncDispatch(
        resolvedMainDB,
        deleteDb({ id: space.id, type: "space" }),
      );
    } catch (rollbackError) {
      console.error(
        "Failed to roll back space database registration",
        rollbackError,
      );
    }
    throw error;
  }

  return toPublicSpace(space);
}

// Owners delete the space for every member; anyone else leaves it. `action`
// is what the caller meant, refused if their role says otherwise.
export async function deleteUserSpace({
  userId,
  spaceId,
  action,
  mainDB,
}: {
  userId: string;
  spaceId: string;
  action: "delete" | "leave";
  mainDB?: DB;
}): Promise<boolean> {
  const resolvedMainDB = mainDB ?? (await getMainHyperDB());
  const space = await selectAsync(await getUserDatabase(userId), {
    selector: getSpaceById,
    args: { id: spaceId },
  });
  if (!space) return false;
  await deleteOrLeaveSpace(resolvedMainDB, { spaceId, userId, action });
  return true;
}

export async function updateUserSpace({
  userId,
  spaceId,
  name,
  mainDB,
}: {
  userId: string;
  spaceId: string;
  name: string;
  mainDB?: DB;
}): Promise<PublicSpace | null> {
  const space = await renameSpace(mainDB ?? (await getMainHyperDB()), {
    spaceId,
    userId,
    name,
  });
  return space ? toPublicSpace(space) : null;
}
