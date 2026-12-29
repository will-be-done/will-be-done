import { asyncDispatch, selectAsync, v } from "@will-be-done/hyperdb";
import {
  createMindmap as createMindmapAction,
  createMindmapNode as createMindmapNodeAction,
  deleteMindmap as deleteMindmapAction,
  deleteMindmapNodes,
  isMindmapNodeWithin,
  isMindmapRoot,
  type Note,
  type Mindmap,
  mindmapBackgroundParentId,
  mindmapById,
  type MindmapNode,
  mindmapNodeById,
  mindmapNodes,
  mindmapParentsOf,
  mindmapRootNode,
  type MindmapNodeSide,
  type MindmapPlacement,
  mindmapsOrdered,
  mindmapTree,
  type MindmapTreeNode,
  moveMindmapNode as moveMindmapNodeAction,
  noteById,
  setBackground,
  type Task,
  taskById,
  updateMindmap as updateMindmapAction,
  updateMindmapNode as updateMindmapNodeAction,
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
import { type Placement } from "./placement";

type SpaceDatabase = Awaited<ReturnType<typeof getSpaceDatabase>>;

export interface PublicMindmap {
  type: "mindmap";
  id: string;
  title: string;
  createdBy: string | null;
  createdByAgent: string | null;
  backgroundAttachmentId: string | null;
  createdAt: number;
}

export interface PublicMindmapNode {
  type: "mindmapNode";
  id: string;
  mindmapId: string;
  parentId: string | null;
  kind: "topic" | "task" | "note";
  taskId: string | null;
  noteId: string | null;
  title: string;
  content: string;
  coverAttachmentId: string | null;
  sensitive: boolean;
  side: MindmapNodeSide;
  position: Point | null;
  collapsed: boolean;
  createdBy: string | null;
  createdByAgent: string | null;
  createdAt: number;
}

type Point = { x: number; y: number };

async function toPublicMindmaps(
  db: SpaceDatabase,
  mindmaps: Mindmap[],
): Promise<PublicMindmap[]> {
  const backgroundOf = await backgroundIdsOf(
    db,
    mindmaps.map((mindmap) => mindmap.id),
    mindmapBackgroundParentId,
  );
  return mindmaps.map((mindmap) => ({
    type: "mindmap",
    id: mindmap.id,
    title: mindmap.title,
    backgroundAttachmentId: backgroundOf(mindmap.id),
    createdBy: mindmap.createdBy ?? null,
    createdByAgent: mindmap.createdByAgent ?? null,
    createdAt: mindmap.createdAt,
  }));
}

const toPublicMindmap = async (db: SpaceDatabase, mindmap: Mindmap) =>
  (await toPublicMindmaps(db, [mindmap]))[0]!;

const backgroundArg = v.optional(v.union(v.string(), v.null()));

const createApiMindmap = action({
  name: "createApiMindmap",
  args: { title: v.string(), backgroundAttachmentId: backgroundArg },
  handler: function* ({ title, backgroundAttachmentId }) {
    const mindmap = yield* createMindmapAction({ title });
    if (backgroundAttachmentId) {
      yield* setBackground({
        parentId: mindmapBackgroundParentId(mindmap.id),
        attachmentId: backgroundAttachmentId,
      });
    }
    return mindmap;
  },
});

const updateApiMindmap = action({
  name: "updateApiMindmap",
  args: {
    id: v.string(),
    title: v.optional(v.string()),
    backgroundAttachmentId: backgroundArg,
  },
  handler: function* ({ id, title, backgroundAttachmentId }) {
    const mindmap =
      title === undefined
        ? yield* mindmapById({ id })
        : yield* updateMindmapAction({ id, mindmap: { title } });
    if (!mindmap) throw new ResourceNotFoundError("Mindmap");
    if (backgroundAttachmentId !== undefined) {
      yield* setBackground({
        parentId: mindmapBackgroundParentId(id),
        attachmentId: backgroundAttachmentId,
      });
    }
    return mindmap;
  },
});

// A node can link both a task and a note after concurrent conversions; it
// shows whichever exists, task first, as the tree does.
export const toPublicNode = (
  { node, task, note }: { node: MindmapNode; task?: Task; note?: Note },
  parentId: string | null,
): PublicMindmapNode => {
  const kind =
    task || (!note && node.taskId)
      ? "task"
      : note || node.noteId
        ? "note"
        : "topic";
  return {
    type: "mindmapNode",
    id: node.id,
    mindmapId: node.mindmapId,
    parentId,
    kind,
    taskId: kind === "task" ? node.taskId : null,
    noteId: kind === "note" ? (node.noteId ?? null) : null,
    title: kind === "topic" ? node.title : ((task ?? note)?.title ?? ""),
    content: (kind === "topic" ? node.content : (task ?? note)?.content) ?? "",
    coverAttachmentId:
      (kind === "topic"
        ? node.coverAttachmentId
        : (task ?? note)?.coverAttachmentId) ?? null,
    sensitive:
      (kind === "topic" ? node.sensitive : (task ?? note)?.sensitive) ?? false,
    side: node.side,
    position:
      node.parentId === null && !isMindmapRoot(node)
        ? { x: node.x ?? 0, y: node.y ?? 0 }
        : null,
    collapsed: node.collapsed,
    createdBy: node.createdBy ?? null,
    createdByAgent: node.createdByAgent ?? null,
    createdAt: node.createdAt,
  };
};

async function publicNode(
  db: SpaceDatabase,
  node: MindmapNode,
): Promise<PublicMindmapNode> {
  const [task, note] = await Promise.all([
    node.taskId
      ? selectAsync(db, { selector: taskById, args: { id: node.taskId } })
      : undefined,
    node.noteId
      ? selectAsync(db, { selector: noteById, args: { id: node.noteId } })
      : undefined,
  ]);
  return toPublicNode({ node, task, note }, node.parentId);
}

async function requireMindmap(db: SpaceDatabase, mindmapId: string) {
  const mindmap = await selectAsync(db, {
    selector: mindmapById,
    args: { id: mindmapId },
  });
  if (!mindmap) throw new ResourceNotFoundError("Mindmap");
  return mindmap;
}

async function requireNode(db: SpaceDatabase, nodeId: string) {
  const node = await selectAsync(db, {
    selector: mindmapNodeById,
    args: { id: nodeId },
  });
  if (node) return node;
  // A center topic whose row has not synced yet.
  const mindmap = await selectAsync(db, {
    selector: mindmapById,
    args: { id: nodeId },
  });
  if (!mindmap) throw new ResourceNotFoundError("Mindmap node");
  return mindmapRootNode(mindmap);
}

async function resolvePlacement({
  db,
  mindmapId,
  parentId,
  placement,
  side,
  movingId,
}: {
  db: SpaceDatabase;
  mindmapId: string;
  parentId: string;
  placement: Placement;
  side?: MindmapNodeSide;
  movingId?: string;
}): Promise<MindmapPlacement> {
  if (parentId !== mindmapId) {
    const parent = await selectAsync(db, {
      selector: mindmapNodeById,
      args: { id: parentId },
    });
    if (!parent || parent.mindmapId !== mindmapId) {
      throw new ResourceNotFoundError("Parent node");
    }
  }
  const parent = parentId;
  if (placement.kind === "first" || placement.kind === "last") {
    return {
      parentId: parent,
      position: placement.kind,
      ...(side === undefined ? {} : { side }),
    };
  }

  const anchor = await selectAsync(db, {
    selector: mindmapNodeById,
    args: { id: placement.anchorId },
  });
  if (
    !anchor ||
    anchor.mindmapId !== mindmapId ||
    anchor.parentId !== parent ||
    anchor.id === movingId
  ) {
    throw new InvalidPlacementError(
      "Placement anchor must be a node under the destination parent",
    );
  }
  return { siblingId: anchor.id, edge: placement.kind };
}

export async function listMindmaps({
  spaceId,
  userId,
}: {
  spaceId: string;
  userId: string;
}): Promise<PublicMindmap[]> {
  const db = await getSpaceDatabase(spaceId, userId);
  return toPublicMindmaps(
    db,
    await selectAsync(db, { selector: mindmapsOrdered, args: {} }),
  );
}

export async function getMindmap({
  spaceId,
  userId,
  mindmapId,
}: {
  spaceId: string;
  userId: string;
  mindmapId: string;
}): Promise<{ mindmap: PublicMindmap; nodes: PublicMindmapNode[] }> {
  const db = await getSpaceDatabase(spaceId, userId);
  const tree = await selectAsync(db, {
    selector: mindmapTree,
    args: { mindmapId },
  });
  if (!tree) throw new ResourceNotFoundError("Mindmap");

  // Depth-first from the center topic, so every parent precedes its children
  // and siblings keep their order. Nodes reflect the same conflict repair the
  // apps show.
  const nodes: PublicMindmapNode[] = [toPublicNode({ node: tree.root }, null)];
  const visit = (trees: MindmapTreeNode[], parentId: string) => {
    for (const tree of trees) {
      nodes.push(toPublicNode(tree, parentId));
      visit(tree.children, tree.node.id);
    }
  };
  visit(tree.branches, tree.root.id);
  for (const floating of tree.floating) {
    nodes.push(toPublicNode(floating, null));
    visit(floating.children, floating.node.id);
  }

  return { mindmap: await toPublicMindmap(db, tree.mindmap), nodes };
}

export async function createMindmap({
  spaceId,
  userId,
  title,
  backgroundAttachmentId,
}: {
  spaceId: string;
  userId: string;
  title: string;
  backgroundAttachmentId?: string | null;
}): Promise<PublicMindmap> {
  const db = await getSpaceDatabase(spaceId, userId);
  const mindmap = await withBackgroundCheck("Mindmap", () =>
    asyncDispatch(db, createApiMindmap({ title, backgroundAttachmentId })),
  );
  return toPublicMindmap(db, mindmap);
}

export async function updateMindmap({
  spaceId,
  userId,
  mindmapId,
  title,
  backgroundAttachmentId,
}: {
  spaceId: string;
  userId: string;
  mindmapId: string;
  title?: string;
  backgroundAttachmentId?: string | null;
}): Promise<PublicMindmap> {
  const db = await getSpaceDatabase(spaceId, userId);
  await requireMindmap(db, mindmapId);
  const mindmap = await withBackgroundCheck("Mindmap", () =>
    asyncDispatch(
      db,
      updateApiMindmap({ id: mindmapId, title, backgroundAttachmentId }),
    ),
  );
  return toPublicMindmap(db, mindmap);
}

export async function deleteMindmap({
  spaceId,
  userId,
  mindmapId,
}: {
  spaceId: string;
  userId: string;
  mindmapId: string;
}): Promise<void> {
  const db = await getSpaceDatabase(spaceId, userId);
  await requireMindmap(db, mindmapId);
  await asyncDispatch(db, deleteMindmapAction({ id: mindmapId }));
}

export async function createMindmapNode({
  spaceId,
  userId,
  mindmapId,
  parentId = mindmapId,
  placement = { kind: "last" },
  position,
  side,
  title,
  taskId,
  noteId,
}: {
  spaceId: string;
  userId: string;
  mindmapId: string;
  parentId?: string;
  placement?: Placement;
  position?: Point;
  side?: MindmapNodeSide;
  title?: string;
  taskId?: string;
  noteId?: string;
}): Promise<PublicMindmapNode> {
  const db = await getSpaceDatabase(spaceId, userId);
  await requireMindmap(db, mindmapId);
  if (taskId !== undefined) {
    const task = await selectAsync(db, {
      selector: taskById,
      args: { id: taskId },
    });
    if (!task) throw new ResourceNotFoundError("Task");
  }
  if (noteId !== undefined) {
    const note = await selectAsync(db, {
      selector: noteById,
      args: { id: noteId },
    });
    if (!note) throw new ResourceNotFoundError("Note");
  }

  const node = await asyncDispatch(
    db,
    createMindmapNodeAction({
      mindmapId,
      placement:
        position ??
        (await resolvePlacement({
          db,
          mindmapId,
          parentId,
          placement,
          side,
        })),
      ...(taskId !== undefined
        ? { taskId }
        : noteId !== undefined
          ? { noteId }
          : { title: title ?? "" }),
    }),
  );
  return publicNode(db, node);
}

export async function updateMindmapNode({
  spaceId,
  userId,
  nodeId,
  title,
  content,
  collapsed,
  side,
  coverAttachmentId,
  sensitive,
}: {
  spaceId: string;
  userId: string;
  nodeId: string;
  title?: string;
  content?: string;
  collapsed?: boolean;
  side?: MindmapNodeSide;
  coverAttachmentId?: string | null;
  sensitive?: boolean;
}): Promise<PublicMindmapNode> {
  const db = await getSpaceDatabase(spaceId, userId);
  const node = await requireNode(db, nodeId);
  if (
    (title !== undefined ||
      content !== undefined ||
      coverAttachmentId !== undefined ||
      sensitive !== undefined) &&
    (node.taskId || node.noteId)
  ) {
    throw new ConflictError(
      "A task or note node shows its item's title, description, cover and sensitive flag; update the item instead",
    );
  }
  if (sensitive !== undefined && isMindmapRoot(node)) {
    throw new ConflictError(
      "The central topic names the mindmap and can't be sensitive",
    );
  }

  try {
    const updated = await asyncDispatch(
      db,
      updateMindmapNodeAction({
        id: nodeId,
        node: {
          ...(title === undefined ? {} : { title }),
          ...(content === undefined ? {} : { content }),
          ...(collapsed === undefined ? {} : { collapsed }),
          ...(side === undefined ? {} : { side }),
          ...(coverAttachmentId === undefined ? {} : { coverAttachmentId }),
          ...(sensitive === undefined ? {} : { sensitive }),
        },
      }),
    );
    return await publicNode(db, updated);
  } catch (error) {
    if (
      coverAttachmentId !== undefined &&
      error instanceof Error &&
      (error.message === "Cover must be an image attachment" ||
        error.message === "Cover attachment is not linked to this item")
    ) {
      throw new BadRequestError(error.message);
    }
    throw error;
  }
}

export async function moveMindmapNode({
  spaceId,
  userId,
  nodeId,
  parentId,
  placement = { kind: "last" },
  position,
  side,
}: {
  spaceId: string;
  userId: string;
  nodeId: string;
  parentId?: string;
  placement?: Placement;
  position?: Point;
  side?: MindmapNodeSide;
}): Promise<PublicMindmapNode> {
  const db = await getSpaceDatabase(spaceId, userId);
  const node = await requireNode(db, nodeId);
  if (isMindmapRoot(node)) {
    throw new ConflictError("The central topic cannot move");
  }
  const nodes = await selectAsync(db, {
    selector: mindmapNodes,
    args: { mindmapId: node.mindmapId },
  });
  if (
    parentId !== undefined &&
    isMindmapNodeWithin(
      mindmapParentsOf(node.mindmapId, nodes),
      nodeId,
      parentId,
    )
  ) {
    throw new ConflictError("A node cannot move into its own subtree");
  }
  if (position && (node.taskId || node.noteId)) {
    throw new ConflictError("Only topics float");
  }

  const moved = await asyncDispatch(
    db,
    moveMindmapNodeAction({
      id: nodeId,
      placement:
        position ??
        (await resolvePlacement({
          db,
          mindmapId: node.mindmapId,
          parentId: parentId ?? node.mindmapId,
          placement,
          side,
          movingId: nodeId,
        })),
    }),
  );
  return publicNode(db, moved);
}

export async function deleteMindmapNode({
  spaceId,
  userId,
  nodeId,
}: {
  spaceId: string;
  userId: string;
  nodeId: string;
}): Promise<void> {
  const db = await getSpaceDatabase(spaceId, userId);
  const node = await requireNode(db, nodeId);
  if (isMindmapRoot(node)) {
    throw new ConflictError(
      "The central topic goes with its mindmap; delete the mindmap instead",
    );
  }
  await asyncDispatch(db, deleteMindmapNodes({ ids: [nodeId] }));
}
