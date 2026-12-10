import {
  deleteRows,
  insert,
  selectFrom,
  upsert,
  v,
  type ActionGenerator,
  type Infer,
  type SelectorGenerator,
} from "@will-be-done/hyperdb";
import {
  generateJitteredKeyBetween,
  generateNJitteredKeysBetween,
} from "fractional-indexing-jittered";
import { uuidv7 } from "uuidv7";
import { action, selector } from "../builders";
import {
  isProject,
  projectFolderType,
  projectFoldersTable,
  projectsTable,
  type Project,
  type ProjectFolder,
} from "./tables";

export type ProjectTreeRow = Project | ProjectFolder;

export type ProjectTreeNode =
  | { kind: "folder"; folder: ProjectFolder; children: ProjectTreeNode[] }
  | { kind: "project"; project: Project; children: ProjectTreeNode[] };

export const projectTreeNodeOf = (node: ProjectTreeNode): ProjectTreeRow =>
  node.kind === "folder" ? node.folder : node.project;

const compareRows = (a: ProjectTreeRow, b: ProjectTreeRow) =>
  a.orderToken < b.orderToken
    ? -1
    : a.orderToken > b.orderToken
      ? 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0;

const isTreeRow = (row: ProjectTreeRow) => !isProject(row) || !row.isInbox;

/**
 * The parent each sidebar node shows under, null at the root. Concurrent moves
 * merge per field, so every replica repairs the same way on read:
 * - a parent that is missing, or is the inbox, puts the node at the root;
 * - a parent cycle is broken at its smallest ID, which goes to the root.
 */
export function projectTreeParentsOf(
  rows: readonly ProjectTreeRow[],
): Map<string, string | null> {
  const treeRows = rows.filter(isTreeRow);
  const ids = new Set(treeRows.map((row) => row.id));
  const parentOf = new Map<string, string | null>();
  for (const row of treeRows) {
    const parentId = row.parentId ?? null;
    parentOf.set(
      row.id,
      parentId !== null && ids.has(parentId) ? parentId : null,
    );
  }

  const done = new Set<string>();
  for (const row of treeRows) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let current: string | null = row.id;
    while (current !== null && !done.has(current)) {
      if (onPath.has(current)) {
        const cycle = path.slice(path.indexOf(current));
        const breaker = cycle.reduce((min, id) => (id < min ? id : min));
        parentOf.set(breaker, null);
        break;
      }
      onPath.add(current);
      path.push(current);
      current = parentOf.get(current) ?? null;
    }
    for (const id of path) done.add(id);
  }
  return parentOf;
}

/** Whether `nodeId` is `ancestorId` or lies under it, as the tree shows them. */
export function isProjectTreeNodeWithin(
  parentOf: ReadonlyMap<string, string | null>,
  ancestorId: string,
  nodeId: string,
) {
  for (
    let current: string | null = nodeId;
    current !== null;
    current = parentOf.get(current) ?? null
  ) {
    if (current === ancestorId) return true;
  }
  return false;
}

const childrenByParent = (
  rows: readonly ProjectTreeRow[],
  parentOf: ReadonlyMap<string, string | null>,
) => {
  const childrenOf = new Map<string | null, ProjectTreeRow[]>();
  for (const row of rows) {
    if (!parentOf.has(row.id)) continue;
    const parentId = parentOf.get(row.id) ?? null;
    const siblings = childrenOf.get(parentId);
    if (siblings) siblings.push(row);
    else childrenOf.set(parentId, [row]);
  }
  for (const siblings of childrenOf.values()) siblings.sort(compareRows);
  return childrenOf;
};

/** The sidebar tree of folders and projects, without the inbox. */
export function buildProjectTree(
  rows: readonly ProjectTreeRow[],
): ProjectTreeNode[] {
  const childrenOf = childrenByParent(rows, projectTreeParentsOf(rows));
  const build = (parentId: string | null): ProjectTreeNode[] =>
    (childrenOf.get(parentId) ?? []).map((row) =>
      isProject(row)
        ? { kind: "project", project: row, children: build(row.id) }
        : { kind: "folder", folder: row, children: build(row.id) },
    );
  return build(null);
}

/** Every node depth-first, with its depth and its ancestors' titles. */
export function flattenProjectTree(roots: readonly ProjectTreeNode[]) {
  const result: { node: ProjectTreeNode; depth: number; path: string[] }[] = [];
  const walk = (nodes: readonly ProjectTreeNode[], path: string[]) => {
    for (const node of nodes) {
      result.push({ node, depth: path.length, path });
      walk(node.children, [...path, projectTreeNodeOf(node).title]);
    }
  };
  walk(roots, []);
  return result;
}

// Projects and folders are a small, user-created collection.
function* allTreeRows(): SelectorGenerator<ProjectTreeRow[]> {
  const projects = yield* selectFrom(projectsTable, "byOrderToken");
  const folders = yield* selectFrom(projectFoldersTable, "byOrderToken");
  return [...projects, ...folders];
}

export const projectTree = selector({
  name: "projectTree",
  args: {},
  handler: function* projectTree(): SelectorGenerator<ProjectTreeNode[]> {
    return buildProjectTree(yield* allTreeRows());
  },
});

/** Every project for pickers: the inbox, then the tree depth-first. */
export const projectsInTreeOrder = selector({
  name: "projectsInTreeOrder",
  args: {},
  handler: function* projectsInTreeOrder(): SelectorGenerator<
    { project: Project; path: string[] }[]
  > {
    const rows = yield* allTreeRows();
    const inbox = rows.filter(
      (row): row is Project => isProject(row) && row.isInbox,
    );
    return [
      ...inbox.map((project) => ({ project, path: [] })),
      ...flattenProjectTree(buildProjectTree(rows)).flatMap(({ node, path }) =>
        node.kind === "project" ? [{ project: node.project, path }] : [],
      ),
    ];
  },
});

export const projectFolderById = selector({
  name: "projectFolderById",
  args: { id: v.string() },
  handler: function* projectFolderById({ id }) {
    return (yield* selectFrom(projectFoldersTable, "byId")
      .where((q) => q.eq("id", id))
      .first()) as ProjectFolder | undefined;
  },
});

/** The folders and projects above a project, root first. */
export const projectAncestors = selector({
  name: "projectAncestors",
  args: { id: v.string() },
  handler: function* projectAncestors({
    id,
  }): SelectorGenerator<ProjectTreeRow[]> {
    const rows = yield* allTreeRows();
    const byId = new Map(rows.map((row) => [row.id, row]));
    const parentOf = projectTreeParentsOf(rows);
    const ancestors: ProjectTreeRow[] = [];
    for (
      let current = parentOf.get(id) ?? null;
      current !== null;
      current = parentOf.get(current) ?? null
    ) {
      const row = byId.get(current);
      if (row) ancestors.unshift(row);
    }
    return ancestors;
  },
});

function* writeTreeRow(row: ProjectTreeRow) {
  if (isProject(row)) yield* upsert(projectsTable, [row]);
  else yield* upsert(projectFoldersTable, [row]);
}

export const projectTreePlacement = v.union(
  v.object({
    // null for the root.
    parentId: v.union(v.string(), v.null()),
    position: v.union(v.literal("first"), v.literal("last")),
  }),
  v.object({
    siblingId: v.string(),
    edge: v.union(v.literal("before"), v.literal("after")),
  }),
);
export type ProjectTreePlacement = Infer<typeof projectTreePlacement>;

/**
 * The tree rows for a write, with every cycle break stored. A read repairs a
 * cycle by putting its smallest ID at the root; a write that leaves the stored
 * edge would let that node jump under its old parent once the cycle is gone.
 */
function* treeRowsForWrite() {
  const stored = (yield* allTreeRows()).filter(isTreeRow);
  const ids = new Set(stored.map((row) => row.id));
  const parentOf = projectTreeParentsOf(stored);
  const rows: ProjectTreeRow[] = [];
  for (const row of stored) {
    const isBroken =
      row.parentId != null &&
      ids.has(row.parentId) &&
      parentOf.get(row.id) === null;
    if (isBroken) {
      const repaired = { ...row, parentId: null };
      yield* writeTreeRow(repaired);
      rows.push(repaired);
    } else {
      rows.push(row);
    }
  }
  return {
    rows,
    parentOf,
    byId: new Map(rows.map((row) => [row.id, row])),
    childrenOf: childrenByParent(rows, parentOf),
  };
}

/**
 * Writes `ordered` as the children of `parentId`, giving the `moved` rows
 * their parent and order keys. Keys normally fit between the unmoved
 * neighbors; siblings sharing a token (ties sort by ID) leave no room, so then
 * the whole list is rekeyed in its shown order.
 */
function* writeChildren(
  parentId: string | null,
  ordered: readonly ProjectTreeRow[],
  moved: ReadonlySet<string>,
) {
  const runs: { start: number; end: number }[] = [];
  for (let i = 0; i < ordered.length; i++) {
    if (!moved.has(ordered[i]!.id)) continue;
    const start = i;
    while (i + 1 < ordered.length && moved.has(ordered[i + 1]!.id)) i++;
    runs.push({ start, end: i + 1 });
  }
  const fits = runs.every(({ start, end }) => {
    const before = ordered[start - 1]?.orderToken;
    const after = ordered[end]?.orderToken;
    return before === undefined || after === undefined || before < after;
  });

  if (!fits) {
    const keys = generateNJitteredKeysBetween(null, null, ordered.length);
    for (const [index, row] of ordered.entries()) {
      yield* writeTreeRow({
        ...row,
        ...(moved.has(row.id) ? { parentId } : {}),
        orderToken: keys[index]!,
      });
    }
    return;
  }

  for (const { start, end } of runs) {
    const keys = generateNJitteredKeysBetween(
      ordered[start - 1]?.orderToken ?? null,
      ordered[end]?.orderToken ?? null,
      end - start,
    );
    for (let i = start; i < end; i++) {
      yield* writeTreeRow({
        ...ordered[i]!,
        parentId,
        orderToken: keys[i - start]!,
      });
    }
  }
}

export const moveProjectTreeNode = action({
  name: "moveProjectTreeNode",
  args: { id: v.string(), placement: projectTreePlacement },
  handler: function* moveProjectTreeNode({
    id,
    placement,
  }): ActionGenerator<void> {
    const { byId, parentOf, childrenOf } = yield* treeRowsForWrite();
    const node = byId.get(id);
    if (!node) throw new Error("Project or folder not found");

    let parentId: string | null;
    let siblings: ProjectTreeRow[];
    let index: number;
    if ("siblingId" in placement) {
      if (placement.siblingId === id) return;
      const sibling = byId.get(placement.siblingId);
      if (!sibling) throw new Error("Sibling not found");
      parentId = parentOf.get(sibling.id) ?? null;
      siblings = (childrenOf.get(parentId) ?? []).filter(
        (row) => row.id !== id,
      );
      index = siblings.indexOf(sibling) + (placement.edge === "before" ? 0 : 1);
    } else {
      parentId = placement.parentId;
      if (parentId !== null && !byId.has(parentId)) {
        throw new Error("Parent not found");
      }
      siblings = (childrenOf.get(parentId) ?? []).filter(
        (row) => row.id !== id,
      );
      index = placement.position === "first" ? 0 : siblings.length;
    }

    if (parentId !== null && isProjectTreeNodeWithin(parentOf, id, parentId)) {
      throw new Error("Cannot move a folder or project into itself");
    }

    yield* writeChildren(
      parentId,
      [...siblings.slice(0, index), node, ...siblings.slice(index)],
      new Set([id]),
    );
  },
});

/**
 * Moves the children of nodes about to be deleted into their place, under the
 * nearest surviving ancestor, so deleting a folder or project never deletes
 * what is nested in it.
 */
export function* liftProjectTreeChildren(
  deletedIds: readonly string[],
): ActionGenerator<void> {
  const deleted = new Set(deletedIds);
  const { rows, parentOf, childrenOf } = yield* treeRowsForWrite();
  const order = new Map(
    flattenProjectTree(buildProjectTree(rows)).map(({ node }, index) => [
      projectTreeNodeOf(node).id,
      index,
    ]),
  );

  // Lifted rows grouped by the topmost deleted ancestor whose place they take.
  const lifted = new Map<string, ProjectTreeRow[]>();
  for (const row of rows) {
    if (deleted.has(row.id)) continue;
    let top: string | null = null;
    let current = parentOf.get(row.id) ?? null;
    while (current !== null && deleted.has(current)) {
      top = current;
      current = parentOf.get(current) ?? null;
    }
    if (top === null) continue;
    const group = lifted.get(top);
    if (group) group.push(row);
    else lifted.set(top, [row]);
  }
  if (lifted.size === 0) return;

  const parents = new Set(
    [...lifted.keys()].map((topId) => parentOf.get(topId) ?? null),
  );
  const moved = new Set([...lifted.values()].flat().map((row) => row.id));
  for (const parentId of parents) {
    const ordered = (childrenOf.get(parentId) ?? []).flatMap((row) =>
      deleted.has(row.id)
        ? (lifted.get(row.id) ?? []).sort(
            (a, b) => order.get(a.id)! - order.get(b.id)!,
          )
        : [row],
    );
    yield* writeChildren(parentId, ordered, moved);
  }
}

/**
 * A key before or after every project and folder. Keys are only compared
 * within one parent, so the smallest or largest key anywhere also places a
 * node first or last under any parent.
 */
export function* projectTreeEdgeToken(
  position: "first" | "last",
): SelectorGenerator<string> {
  const order = position === "first" ? "asc" : "desc";
  const project = yield* selectFrom(projectsTable, "byOrderToken")
    .order(order)
    .first();
  const folder = yield* selectFrom(projectFoldersTable, "byOrderToken")
    .order(order)
    .first();
  const tokens = [project?.orderToken, folder?.orderToken].filter(
    (token): token is string => token !== undefined,
  );
  if (tokens.length === 0) return generateJitteredKeyBetween(null, null);
  if (position === "first") {
    return generateJitteredKeyBetween(
      null,
      tokens.reduce((a, b) => (a < b ? a : b)),
    );
  }
  return generateJitteredKeyBetween(
    tokens.reduce((a, b) => (a > b ? a : b)),
    null,
  );
}

export const createProjectFolder = action({
  name: "createProjectFolder",
  args: {
    folder: v.partial(projectFoldersTable.v()),
    // Under its parent; defaults to last.
    position: v.optional(v.union(v.literal("first"), v.literal("last"))),
  },
  handler: function* createProjectFolder({
    folder,
    position = "last",
  }): ActionGenerator<ProjectFolder> {
    const newFolder: ProjectFolder = {
      type: projectFolderType,
      id: folder.id || uuidv7(),
      title: "New folder",
      parentId: null,
      orderToken: yield* projectTreeEdgeToken(position),
      createdAt: Date.now(),
      ...folder,
    };
    yield* insert(projectFoldersTable, [newFolder]);
    return newFolder;
  },
});

export const updateProjectFolder = action({
  name: "updateProjectFolder",
  args: {
    id: v.string(),
    folder: v.partial(projectFoldersTable.v()),
  },
  handler: function* updateProjectFolder({
    id,
    folder,
  }): ActionGenerator<void> {
    const current = yield* projectFolderById({ id });
    if (!current) throw new Error("Folder not found");
    yield* upsert(projectFoldersTable, [{ ...current, ...folder }]);
  },
});

export const deleteProjectFolders = action({
  name: "deleteProjectFolders",
  args: { ids: v.array(v.string()) },
  handler: function* deleteProjectFolders({ ids }): ActionGenerator<void> {
    yield* liftProjectTreeChildren(ids);
    yield* deleteRows(projectFoldersTable, ids);
  },
});
