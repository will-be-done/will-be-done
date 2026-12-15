import { asyncDispatch, selectAsync, v } from "@will-be-done/hyperdb";
import {
  allProjects,
  createProject as createProjectAction,
  deleteProjects,
  isProject,
  isProjectColor,
  isProjectTreeNodeWithin,
  moveProjectTreeNode,
  projectBackgroundParentId,
  projectById,
  projectTree,
  projectTreeNodeOf,
  projectTreePlacement,
  projectsTable,
  setBackground,
  updateProject as updateProjectAction,
  type Project,
  type ProjectColor,
  type ProjectTreePlacement,
  type ProjectTreeRow,
} from "@will-be-done/slices/space";
import { action } from "../builders";
import { backgroundIdsOf, withBackgroundCheck } from "./backgrounds";
import { getSpaceDatabase } from "./databaseAccess";
import {
  BadRequestError,
  ConflictError,
  InvalidPlacementError,
  ResourceNotFoundError,
} from "./errors";
import type { Placement } from "./placement";

export interface PublicProject {
  id: string;
  title: string;
  icon: string;
  color: ProjectColor | null;
  backgroundAttachmentId: string | null;
  isInbox: boolean;
  createdBy: string | null;
  createdByAgent: string | null;
  parentId: string | null;
  createdAt: number;
}

export type SpaceDatabase = Awaited<ReturnType<typeof getSpaceDatabase>>;

/** The sidebar tree depth-first, with each row's repaired parent. */
export async function loadProjectTree(db: SpaceDatabase) {
  const tree = await selectAsync(db, { selector: projectTree, args: {} });
  const rows: ProjectTreeRow[] = [];
  const parentOf = new Map<string, string | null>();
  const walk = (nodes: typeof tree, parentId: string | null) => {
    for (const node of nodes) {
      const row = projectTreeNodeOf(node);
      rows.push(row);
      parentOf.set(row.id, parentId);
      walk(node.children, row.id);
    }
  };
  walk(tree, null);
  return { rows, parentOf };
}

type TreeParents = ReadonlyMap<string, string | null>;

export function assertTreeParent(
  parentOf: TreeParents,
  nodeId: string | undefined,
  parentId: string | null,
) {
  if (parentId === null) return;
  if (!parentOf.has(parentId)) {
    throw new ConflictError(
      "Parent must be an existing folder or project other than the inbox",
    );
  }
  if (nodeId && isProjectTreeNodeWithin(parentOf, nodeId, parentId)) {
    throw new ConflictError("Cannot move a folder or project into itself");
  }
}

/** Where a node goes in the sidebar tree; `parentId` undefined keeps its parent. */
export function resolveTreePlacement({
  parentOf,
  nodeId,
  placement,
  parentId,
}: {
  parentOf: TreeParents;
  nodeId?: string;
  placement: Placement;
  parentId: string | null | undefined;
}): ProjectTreePlacement {
  if (placement.kind === "before" || placement.kind === "after") {
    if (parentId !== undefined) {
      throw new BadRequestError(
        "parentId cannot be combined with an anchor placement",
      );
    }
    if (!parentOf.has(placement.anchorId)) {
      throw new InvalidPlacementError(
        "Placement anchor must be a folder or a project other than the inbox",
      );
    }
    if (placement.anchorId !== nodeId) {
      assertTreeParent(
        parentOf,
        nodeId,
        parentOf.get(placement.anchorId) ?? null,
      );
    }
    return { siblingId: placement.anchorId, edge: placement.kind };
  }
  const target =
    parentId === undefined
      ? nodeId
        ? (parentOf.get(nodeId) ?? null)
        : null
      : parentId;
  assertTreeParent(parentOf, nodeId, target);
  return { parentId: target, position: placement.kind };
}

async function toPublicProjects(
  db: SpaceDatabase,
  projects: Project[],
  parentOf: TreeParents,
): Promise<PublicProject[]> {
  const backgroundOf = await backgroundIdsOf(
    db,
    projects.map((project) => project.id),
    projectBackgroundParentId,
  );
  return projects.map(
    ({
      id,
      title,
      icon,
      color,
      isInbox,
      createdBy,
      createdByAgent,
      createdAt,
    }) => ({
      id,
      title,
      icon,
      color: isProjectColor(color) ? color : null,
      backgroundAttachmentId: backgroundOf(id),
      isInbox,
      parentId: parentOf.get(id) ?? null,
      createdBy: createdBy ?? null,
      createdByAgent: createdByAgent ?? null,
      createdAt,
    }),
  );
}

async function toPublicProject(db: SpaceDatabase, project: Project) {
  const { parentOf } = await loadProjectTree(db);
  return (await toPublicProjects(db, [project], parentOf))[0]!;
}

const updateApiProject = action({
  name: "updateApiProject",
  args: {
    id: v.string(),
    project: v.partial(projectsTable.v()),
    backgroundAttachmentId: v.optional(v.union(v.string(), v.null())),
    placement: v.optional(projectTreePlacement),
  },
  handler: function* ({ id, project, backgroundAttachmentId, placement }) {
    yield* updateProjectAction({ id, project });
    if (placement) yield* moveProjectTreeNode({ id, placement });
    if (backgroundAttachmentId !== undefined) {
      yield* setBackground({
        parentId: projectBackgroundParentId(id),
        attachmentId: backgroundAttachmentId,
      });
    }
  },
});

const createApiProject = action({
  name: "createApiProject",
  args: {
    project: v.partial(projectsTable.v()),
    placement: projectTreePlacement,
    backgroundAttachmentId: v.optional(v.union(v.string(), v.null())),
  },
  handler: function* ({ project, placement, backgroundAttachmentId }) {
    const created = yield* createProjectAction({
      project,
      position: "append",
    });
    yield* moveProjectTreeNode({ id: created.id, placement });
    if (backgroundAttachmentId) {
      yield* setBackground({
        parentId: projectBackgroundParentId(created.id),
        attachmentId: backgroundAttachmentId,
      });
    }
    return created;
  },
});

export async function listSpaceProjects({
  spaceId,
  userId,
}: {
  spaceId: string;
  userId: string;
}): Promise<PublicProject[]> {
  const db = await getSpaceDatabase(spaceId, userId);
  const inboxes = (
    await selectAsync(db, { selector: allProjects, args: {} })
  ).filter((project) => project.isInbox);
  const { rows, parentOf } = await loadProjectTree(db);
  const projects = rows.filter((row): row is Project => isProject(row));
  return toPublicProjects(db, [...inboxes, ...projects], parentOf);
}

export async function getSpaceProject({
  spaceId,
  projectId,
  userId,
}: {
  spaceId: string;
  projectId: string;
  userId: string;
}): Promise<PublicProject> {
  const db = await getSpaceDatabase(spaceId, userId);
  const project = await selectAsync(db, {
    selector: projectById,
    args: { id: projectId },
  });
  if (!project) throw new ResourceNotFoundError("Project");
  return toPublicProject(db, project);
}

export async function createSpaceProject({
  spaceId,
  userId,
  title,
  icon = "",
  color,
  backgroundAttachmentId,
  parentId,
  placement = { kind: "last" },
}: {
  spaceId: string;
  userId: string;
  title: string;
  icon?: string;
  color?: ProjectColor | null;
  backgroundAttachmentId?: string | null;
  parentId?: string | null;
  placement?: Placement;
}): Promise<PublicProject> {
  const db = await getSpaceDatabase(spaceId, userId);
  const { parentOf } = await loadProjectTree(db);
  const project = await withBackgroundCheck("Project", () =>
    asyncDispatch(
      db,
      createApiProject({
        project: { title, icon, ...(color ? { color } : {}) },
        placement: resolveTreePlacement({ parentOf, placement, parentId }),
        backgroundAttachmentId,
      }),
    ),
  );
  return toPublicProject(db, project);
}

async function currentProject(db: SpaceDatabase, projectId: string) {
  const project = await selectAsync(db, {
    selector: projectById,
    args: { id: projectId },
  });
  if (!project) throw new ResourceNotFoundError("Project");
  return project;
}

export async function updateSpaceProject({
  spaceId,
  projectId,
  userId,
  updates,
}: {
  spaceId: string;
  projectId: string;
  userId: string;
  updates: {
    title?: string;
    icon?: string;
    color?: ProjectColor | null;
    backgroundAttachmentId?: string | null;
    parentId?: string | null;
  };
}): Promise<PublicProject> {
  const db = await getSpaceDatabase(spaceId, userId);
  const current = await currentProject(db, projectId);
  const { parentOf } = await loadProjectTree(db);
  // A repaired cycle shows a parent its stored row lacks; writing the
  // requested parent also stores the repair.
  const moves =
    updates.parentId !== undefined &&
    (updates.parentId !== (parentOf.get(projectId) ?? null) ||
      updates.parentId !== (current.parentId ?? null));
  if (moves && current.isInbox) {
    throw new ConflictError("Inbox project cannot be nested");
  }

  await withBackgroundCheck("Project", () =>
    asyncDispatch(
      db,
      updateApiProject({
        id: projectId,
        project: {
          ...(updates.title === undefined ? {} : { title: updates.title }),
          ...(updates.icon === undefined ? {} : { icon: updates.icon }),
          ...(updates.color === undefined ? {} : { color: updates.color }),
        },
        backgroundAttachmentId: updates.backgroundAttachmentId,
        placement: moves
          ? resolveTreePlacement({
              parentOf,
              nodeId: projectId,
              placement: { kind: "last" },
              parentId: updates.parentId,
            })
          : undefined,
      }),
    ),
  );

  return toPublicProject(db, await currentProject(db, projectId));
}

export async function moveSpaceProject({
  spaceId,
  projectId,
  userId,
  placement,
  parentId,
}: {
  spaceId: string;
  projectId: string;
  userId: string;
  placement: Placement;
  parentId?: string | null;
}): Promise<PublicProject> {
  const db = await getSpaceDatabase(spaceId, userId);
  const current = await currentProject(db, projectId);
  if (current.isInbox) throw new ConflictError("Inbox project cannot be moved");
  const { parentOf } = await loadProjectTree(db);
  await asyncDispatch(
    db,
    moveProjectTreeNode({
      id: projectId,
      placement: resolveTreePlacement({
        parentOf,
        nodeId: projectId,
        placement,
        parentId,
      }),
    }),
  );
  return toPublicProject(db, await currentProject(db, projectId));
}

export async function deleteSpaceProject({
  spaceId,
  projectId,
  userId,
}: {
  spaceId: string;
  projectId: string;
  userId: string;
}): Promise<void> {
  const db = await getSpaceDatabase(spaceId, userId);
  const project = await selectAsync(db, {
    selector: projectById,
    args: { id: projectId },
  });
  if (!project) throw new ResourceNotFoundError("Project");
  if (project.isInbox)
    throw new ConflictError("Inbox project cannot be deleted");
  await asyncDispatch(db, deleteProjects({ ids: [projectId] }));
}
