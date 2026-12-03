import { asyncDispatch, selectAsync, v } from "@will-be-done/hyperdb";
import {
  allProjects,
  createProject as createProjectAction,
  deleteProjects,
  isProjectColor,
  projectBackgroundAttachmentIds,
  projectBackgroundParentId,
  projectById,
  projectsTable,
  setBackground,
  updateProject as updateProjectAction,
  type Project,
  type ProjectColor,
} from "@will-be-done/slices/space";
import { action } from "../builders";
import { getSpaceDatabase } from "./databaseAccess";
import {
  BadRequestError,
  ConflictError,
  ResourceNotFoundError,
} from "./errors";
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
  createdAt: number;
}

type SpaceDatabase = Awaited<ReturnType<typeof getSpaceDatabase>>;

async function toPublicProjects(
  db: SpaceDatabase,
  projects: Project[],
): Promise<PublicProject[]> {
  const backgrounds = await selectAsync(db, {
    selector: projectBackgroundAttachmentIds,
    args: { projectIds: projects.map((project) => project.id) },
  });
  return projects.map(({ id, title, icon, color, isInbox, createdAt }) => ({
    id,
    title,
    icon,
    color: isProjectColor(color) ? color : null,
    backgroundAttachmentId: backgrounds[id] ?? null,
    isInbox,
    createdAt,
  }));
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
  placement = { kind: "last" },
}: {
  spaceId: string;
  userId: string;
  title: string;
  icon?: string;
  color?: ProjectColor | null;
  placement?: Placement;
}): Promise<PublicProject> {
  const db = await getSpaceDatabase(spaceId, userId);
  const projects =
    placement.kind === "before" || placement.kind === "after"
      ? await selectAsync(db, { selector: allProjects, args: {} })
      : [];
  const project = await asyncDispatch(
    db,
    createProjectAction({
      project: { title, icon, ...(color ? { color } : {}) },
      position: resolveCreatePosition({ entities: projects, placement }),
    }),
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

  try {
    await asyncDispatch(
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
    );
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "Background must be an image attachment"
    ) {
      throw new BadRequestError(error.message);
    }
    throw error;
  }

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
