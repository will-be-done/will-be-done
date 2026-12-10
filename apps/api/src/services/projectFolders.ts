import { asyncDispatch, selectAsync, v } from "@will-be-done/hyperdb";
import {
  createProjectFolder,
  deleteProjectFolders,
  isProjectFolder,
  moveProjectTreeNode,
  projectFolderById,
  projectTreePlacement,
  updateProjectFolder,
  type ProjectFolder,
} from "@will-be-done/slices/space";
import { action } from "../builders";
import { getSpaceDatabase } from "./databaseAccess";
import { ResourceNotFoundError } from "./errors";
import {
  assertTreeParent,
  loadProjectTree,
  resolveTreePlacement,
  type SpaceDatabase,
} from "./projects";

export interface PublicProjectFolder {
  id: string;
  title: string;
  parentId: string | null;
  createdAt: number;
}

const toPublicFolder = (
  { id, title, createdAt }: ProjectFolder,
  parentOf: ReadonlyMap<string, string | null>,
): PublicProjectFolder => ({
  id,
  title,
  parentId: parentOf.get(id) ?? null,
  createdAt,
});

async function publicFolder(db: SpaceDatabase, folderId: string) {
  const folder = await selectAsync(db, {
    selector: projectFolderById,
    args: { id: folderId },
  });
  if (!folder) throw new ResourceNotFoundError("Project folder");
  const { parentOf } = await loadProjectTree(db);
  return toPublicFolder(folder, parentOf);
}

const updateApiProjectFolder = action({
  name: "updateApiProjectFolder",
  args: {
    id: v.string(),
    title: v.optional(v.string()),
    placement: v.optional(projectTreePlacement),
  },
  handler: function* ({ id, title, placement }) {
    if (title !== undefined) {
      yield* updateProjectFolder({ id, folder: { title } });
    }
    if (placement) yield* moveProjectTreeNode({ id, placement });
  },
});

export async function listSpaceProjectFolders({
  spaceId,
  userId,
}: {
  spaceId: string;
  userId: string;
}): Promise<PublicProjectFolder[]> {
  const db = await getSpaceDatabase(spaceId, userId);
  const { rows, parentOf } = await loadProjectTree(db);
  return rows
    .filter(isProjectFolder)
    .map((folder) => toPublicFolder(folder, parentOf));
}

export async function getSpaceProjectFolder({
  spaceId,
  folderId,
  userId,
}: {
  spaceId: string;
  folderId: string;
  userId: string;
}): Promise<PublicProjectFolder> {
  return publicFolder(await getSpaceDatabase(spaceId, userId), folderId);
}

export async function createSpaceProjectFolder({
  spaceId,
  userId,
  title,
  parentId = null,
}: {
  spaceId: string;
  userId: string;
  title: string;
  parentId?: string | null;
}): Promise<PublicProjectFolder> {
  const db = await getSpaceDatabase(spaceId, userId);
  const { parentOf } = await loadProjectTree(db);
  assertTreeParent(parentOf, undefined, parentId);
  const folder = await asyncDispatch(
    db,
    createProjectFolder({ folder: { title, parentId } }),
  );
  return publicFolder(db, folder.id);
}

export async function updateSpaceProjectFolder({
  spaceId,
  folderId,
  userId,
  updates,
}: {
  spaceId: string;
  folderId: string;
  userId: string;
  updates: { title?: string; parentId?: string | null };
}): Promise<PublicProjectFolder> {
  const db = await getSpaceDatabase(spaceId, userId);
  const folder = await selectAsync(db, {
    selector: projectFolderById,
    args: { id: folderId },
  });
  if (!folder) throw new ResourceNotFoundError("Project folder");
  const { parentOf } = await loadProjectTree(db);
  // A repaired cycle shows a parent its stored row lacks; writing the
  // requested parent also stores the repair.
  const moves =
    updates.parentId !== undefined &&
    (updates.parentId !== (parentOf.get(folderId) ?? null) ||
      updates.parentId !== (folder.parentId ?? null));
  await asyncDispatch(
    db,
    updateApiProjectFolder({
      id: folderId,
      title: updates.title,
      placement: moves
        ? resolveTreePlacement({
            parentOf,
            nodeId: folderId,
            placement: { kind: "last" },
            parentId: updates.parentId,
          })
        : undefined,
    }),
  );
  return publicFolder(db, folderId);
}

export async function deleteSpaceProjectFolder({
  spaceId,
  folderId,
  userId,
}: {
  spaceId: string;
  folderId: string;
  userId: string;
}): Promise<void> {
  const db = await getSpaceDatabase(spaceId, userId);
  const folder = await selectAsync(db, {
    selector: projectFolderById,
    args: { id: folderId },
  });
  if (!folder) throw new ResourceNotFoundError("Project folder");
  await asyncDispatch(db, deleteProjectFolders({ ids: [folderId] }));
}
