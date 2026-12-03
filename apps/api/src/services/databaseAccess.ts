import { asyncDispatch, selectAsync, type DB } from "@will-be-done/hyperdb";
import { spaceDBConfig } from "../db/configs";
import { getHyperDB, getMainHyperDB } from "../db/db";
import { getSpaceById } from "@will-be-done/slices/user";
import { currentUserTrait } from "@will-be-done/slices/traits";
import { userDBConfig } from "../db/configs";
import { canWrite } from "@will-be-done/slices/user";
import { resolveSpaceRole } from "../sharing/actions";
import { getDbById } from "../slices/dbSlice";
import type { SpaceRole } from "../sharing/tables";
import { ResourceNotFoundError } from "./errors";

export type DatabaseType = "user" | "space";

export class DatabaseAccessDeniedError extends Error {
  constructor(databaseType: DatabaseType) {
    super(`Access denied to ${databaseType}`);
    this.name = "DatabaseAccessDeniedError";
  }
}

export const SPACE_READ_ONLY = "SPACE_READ_ONLY";

export class SpaceReadOnlyError extends DatabaseAccessDeniedError {
  readonly code = SPACE_READ_ONLY;
  constructor() {
    super("space");
    this.message = "You have view-only access to this space";
  }
}

export async function getSpaceRole(
  spaceId: string,
  userId: string,
  mainDB?: DB,
): Promise<SpaceRole> {
  const resolvedMainDB = mainDB ?? (await getMainHyperDB());
  const resolve = (register: boolean) =>
    asyncDispatch(
      resolvedMainDB,
      resolveSpaceRole({ spaceId, userId, register, now: Date.now() }),
    );

  const role = await resolve(false);
  if (role) return role;

  const registered = await selectAsync(resolvedMainDB, {
    selector: getDbById,
    args: { id: spaceId, type: "space" },
  });
  if (registered?.deletedAt) throw new ResourceNotFoundError("Space");
  if (registered) throw new DatabaseAccessDeniedError("space");

  // The user may have created this space offline, in which case it is in
  // their own list but not registered yet.
  const userDb = (await getHyperDB(userDBConfig(userId))).db;
  const space = await selectAsync(userDb, {
    selector: getSpaceById,
    args: { id: spaceId },
  });
  if (!space) throw new ResourceNotFoundError("Space");

  const created = await resolve(true);
  if (!created) throw new DatabaseAccessDeniedError("space");
  return created;
}

export async function ensureDatabaseAccessOrCreate(
  {
    dbId,
    dbType,
    userId,
    write = false,
  }: {
    dbId: string;
    dbType: DatabaseType;
    userId: string;
    write?: boolean;
  },
  mainDB?: DB,
): Promise<void> {
  if (dbType === "user") {
    if (userId !== dbId) {
      throw new DatabaseAccessDeniedError(dbType);
    }
    return;
  }

  const role = await getSpaceRole(dbId, userId, mainDB);
  if (write && !canWrite(role)) throw new SpaceReadOnlyError();
}

export async function getSpaceDatabase(
  spaceId: string,
  userId: string,
  mainDB?: DB,
  { write = false }: { write?: boolean } = {},
) {
  await ensureDatabaseAccessOrCreate(
    { dbId: spaceId, dbType: "space", userId, write },
    mainDB,
  );
  const { db } = await getHyperDB(spaceDBConfig(spaceId));
  return db.withTraits(currentUserTrait(userId));
}
