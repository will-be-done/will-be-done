import { asyncDispatch, selectAsync, v } from "@will-be-done/hyperdb";
import {
  allProjects,
  createProject as createProjectAction,
  deleteProjects,
  orderPositionArg,
  isProjectColor,
  projectBackgroundParentId,
  projectById,
  projectsTable,
  setBackground,
  updateProject as updateProjectAction,
  type Project,
  type ProjectColor,
} from "@will-be-done/slices/space";
import { action } from "../builders";
import { backgroundIdsOf, withBackgroundCheck } from "./backgrounds";
import { getSpaceDatabase } from "./databaseAccess";
import { ConflictError, ResourceNotFoundError } from "./errors";
import {
  resolveCreatePosition,
  resolveOrderToken,
  type Placement,
} from "./placement";

export interface PublicProject {
  id: string;
  title: string;
  icon: string;
  color: ProjectColor | null;
  backgroundAttachmentId: string | null;
  isInbox: boolean;
  createdBy: string | null;
  createdAt: number;
}

type SpaceDatabase = Awaited<ReturnType<typeof getSpaceDatabase>>;

async function toPublicProjects(
  db: SpaceDatabase,
  projects: Project[],
): Promise<PublicProject[]> {
  const backgroundOf = await backgroundIdsOf(
    db,
    projects.map((project) => project.id),
    projectBackgroundParentId,
  );
  return projects.map(
    ({ id, title, icon, color, isInbox, createdBy, createdAt }) => ({
      id,
      title,
      icon,
      color: isProjectColor(color) ? color : null,
      backgroundAttachmentId: backgroundOf(id),
      isInbox,
      createdBy: createdBy ?? null,
      createdAt,
    }),
  );
}

const toPublicProject = async (db: SpaceDatabase, project: Project) =>
  (await toPublicProjects(db, [project]))[0]!;

const updateApiProject = action({
  name: "updateApiProject",
  args: {
    id: v.string(),
    project: v.partial(projectsTable.v()),
    backgroundAttachmentId: v.optional(v.union(v.string(), v.null())),
  },
  handler: function* ({ id, project, backgroundAttachmentId }) {
    yield* updateProjectAction({ id, project });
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
    position: orderPositionArg,
    backgroundAttachmentId: v.optional(v.union(v.string(), v.null())),
  },
  handler: function* ({ project, position, backgroundAttachmentId }) {
    const created = yield* createProjectAction({ project, position });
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
  const projects = await selectAsync(db, { selector: allProjects, args: {} });

  return toPublicProjects(db, projects);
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
  placement = { kind: "last" },
}: {
  spaceId: string;
  userId: string;
  title: string;
  icon?: string;
  color?: ProjectColor | null;
  backgroundAttachmentId?: string | null;
  placement?: Placement;
}): Promise<PublicProject> {
  const db = await getSpaceDatabase(spaceId, userId);
  const projects =
    placement.kind === "before" || placement.kind === "after"
      ? await selectAsync(db, { selector: allProjects, args: {} })
      : [];
  const project = await withBackgroundCheck("Project", () =>
    asyncDispatch(
      db,
      createApiProject({
        project: { title, icon, ...(color ? { color } : {}) },
        position: resolveCreatePosition({ entities: projects, placement }),
        backgroundAttachmentId,
      }),
    ),
  );
  return toPublicProject(db, project);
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
  };
}): Promise<PublicProject> {
  const db = await getSpaceDatabase(spaceId, userId);
  const current = await selectAsync(db, {
    selector: projectById,
    args: { id: projectId },
  });
  if (!current) throw new ResourceNotFoundError("Project");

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
      }),
    ),
  );

  const updated = await selectAsync(db, {
    selector: projectById,
    args: { id: projectId },
  });
  if (!updated) throw new ResourceNotFoundError("Project");
  return toPublicProject(db, updated);
}

export async function moveSpaceProject({
  spaceId,
  projectId,
  userId,
  placement,
}: {
  spaceId: string;
  projectId: string;
  userId: string;
  placement: Placement;
}): Promise<PublicProject> {
  const db = await getSpaceDatabase(spaceId, userId);
  const current = await selectAsync(db, {
    selector: projectById,
    args: { id: projectId },
  });
  if (!current) throw new ResourceNotFoundError("Project");
  const projects = (
    await selectAsync(db, { selector: allProjects, args: {} })
  ).filter((project) => project.id !== projectId);
  await asyncDispatch(
    db,
    updateProjectAction({
      id: projectId,
      project: {
        orderToken: resolveOrderToken({ entities: projects, placement }),
      },
    }),
  );
  const updated = await selectAsync(db, {
    selector: projectById,
    args: { id: projectId },
  });
  if (!updated) throw new ResourceNotFoundError("Project");
  return toPublicProject(db, updated);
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
