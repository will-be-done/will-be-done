import { describe, expect, test } from "vitest";
import { DB, execSync, selectSync, syncDispatch } from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { dbIdTrait } from "../traits";
import { registeredSpaceSyncableTables } from "./syncMap";
import {
  createInboxIfNotExists,
  createProject,
  deleteProjects,
} from "./projects";
import { getSpaceBackup, loadSpaceBackup } from "./backup";
import {
  buildProjectTree,
  createProjectFolder,
  deleteProjectFolders,
  moveProjectTreeNode,
  projectAncestors,
  projectTree,
  projectTreeNodeOf,
  type ProjectTreeNode,
  type ProjectTreeRow,
} from "./projectTree";
import {
  projectFolderType,
  projectType,
  type Project,
  type ProjectFolder,
} from "./tables";

const project = (
  id: string,
  parentId: string | null | undefined,
  orderToken = id,
): Project => ({
  type: projectType,
  id,
  title: id,
  icon: "",
  isInbox: false,
  ...(parentId === undefined ? {} : { parentId }),
  orderToken,
  createdAt: 0,
});

const folder = (
  id: string,
  parentId: string | null,
  orderToken = id,
): ProjectFolder => ({
  type: projectFolderType,
  id,
  title: id,
  parentId,
  orderToken,
  createdAt: 0,
});

type Shape = string | [string, Shape[]];
const shape = (nodes: readonly ProjectTreeNode[]): Shape[] =>
  nodes.map((node) => {
    const id = projectTreeNodeOf(node).id;
    return node.children.length > 0 ? [id, shape(node.children)] : id;
  });

function createDB() {
  const db = new DB(new BptreeInmemDriver(), {
    traits: [dbIdTrait("space", "a0000000-0000-4000-8000-000000000001")],
  });
  execSync(db.loadTables(registeredSpaceSyncableTables));
  syncDispatch(db, createInboxIfNotExists({}));
  return db;
}

const treeShape = (db: DB) =>
  shape(selectSync(db, { selector: projectTree, args: {} }));

const addProject = (db: DB, id: string, parentId: string | null = null) =>
  syncDispatch(
    db,
    createProject({ project: { id, title: id, parentId }, position: "append" }),
  );

const addFolder = (db: DB, id: string, parentId: string | null = null) =>
  syncDispatch(
    db,
    createProjectFolder({ folder: { id, title: id, parentId } }),
  );

describe("buildProjectTree", () => {
  test("repairs orphans, cycles and inbox parents the same way in any order", () => {
    const inbox = { ...project("inbox", undefined), isInbox: true };
    const rows: ProjectTreeRow[] = [
      inbox,
      folder("f", null, "a"),
      project("p", "f", "b"),
      project("legacy", undefined, "c"),
      project("orphan", "deleted", "d"),
      project("underInbox", "inbox", "e"),
      folder("x", "y", "f"),
      folder("y", "x", "g"),
      project("sub", "p", "h"),
    ];
    const expected = [
      ["f", [["p", ["sub"]]]],
      "legacy",
      "orphan",
      "underInbox",
      ["x", ["y"]],
    ];

    expect(shape(buildProjectTree(rows))).toEqual(expected);
    expect(shape(buildProjectTree([...rows].reverse()))).toEqual(expected);
  });

  test("orders folders and projects under one parent by order token, then ID", () => {
    expect(
      shape(
        buildProjectTree([
          project("p2", null, "b"),
          folder("f", null, "b"),
          project("p1", null, "a"),
        ]),
      ),
    ).toEqual(["p1", "f", "p2"]);
  });
});

describe("project tree actions", () => {
  test("puts projects and folders created first above every sibling", () => {
    const db = createDB();
    addFolder(db, "f");
    addProject(db, "p", "f");
    syncDispatch(
      db,
      createProjectFolder({
        folder: { id: "g", title: "g", parentId: null },
        position: "first",
      }),
    );
    syncDispatch(
      db,
      createProject({
        project: { id: "q", title: "q", parentId: "f" },
        position: "prepend",
      }),
    );
    syncDispatch(
      db,
      createProject({
        project: { id: "r", title: "r", parentId: null },
        position: "prepend",
      }),
    );
    expect(treeShape(db)).toEqual(["r", "g", ["f", ["q", "p"]]]);
  });

  test("appends new projects and folders after everything at the root", () => {
    const db = createDB();
    addProject(db, "p1");
    addFolder(db, "f");
    addProject(db, "p2");
    expect(treeShape(db)).toEqual(["p1", "f", "p2"]);
  });

  test("moves nodes into parents and next to siblings", () => {
    const db = createDB();
    addFolder(db, "f");
    addProject(db, "a");
    addProject(db, "b");
    addProject(db, "c");

    syncDispatch(
      db,
      moveProjectTreeNode({
        id: "a",
        placement: { parentId: "f", position: "last" },
      }),
    );
    syncDispatch(
      db,
      moveProjectTreeNode({
        id: "c",
        placement: { siblingId: "a", edge: "before" },
      }),
    );
    syncDispatch(
      db,
      moveProjectTreeNode({
        id: "b",
        placement: { parentId: "a", position: "first" },
      }),
    );
    expect(treeShape(db)).toEqual([["f", ["c", ["a", ["b"]]]]]);
    expect(
      selectSync(db, { selector: projectAncestors, args: { id: "b" } }).map(
        (row) => row.id,
      ),
    ).toEqual(["f", "a"]);

    syncDispatch(
      db,
      moveProjectTreeNode({
        id: "a",
        placement: { parentId: null, position: "first" },
      }),
    );
    expect(treeShape(db)).toEqual([
      ["a", ["b"]],
      ["f", ["c"]],
    ]);
  });

  test("refuses to move a node into itself or under the inbox", () => {
    const db = createDB();
    addFolder(db, "f");
    addFolder(db, "g", "f");

    expect(() =>
      syncDispatch(
        db,
        moveProjectTreeNode({
          id: "f",
          placement: { parentId: "g", position: "last" },
        }),
      ),
    ).toThrow("into itself");
    expect(() =>
      syncDispatch(
        db,
        moveProjectTreeNode({
          id: "f",
          placement: { parentId: "f", position: "last" },
        }),
      ),
    ).toThrow("into itself");
    const inbox = syncDispatch(db, createInboxIfNotExists({}));
    expect(() =>
      syncDispatch(
        db,
        moveProjectTreeNode({
          id: "f",
          placement: { parentId: inbox.id, position: "last" },
        }),
      ),
    ).toThrow("Parent not found");
    expect(() =>
      syncDispatch(
        db,
        moveProjectTreeNode({
          id: inbox.id,
          placement: { parentId: null, position: "last" },
        }),
      ),
    ).toThrow("not found");
    expect(treeShape(db)).toEqual([["f", ["g"]]]);
  });

  test("deleting a folder or project lifts its children into its place", () => {
    const db = createDB();
    addProject(db, "before");
    addFolder(db, "f");
    addProject(db, "after");
    addProject(db, "a", "f");
    addFolder(db, "g", "f");
    addProject(db, "b", "g");
    addProject(db, "c", "f");

    syncDispatch(db, deleteProjectFolders({ ids: ["f", "g"] }));
    expect(treeShape(db)).toEqual(["before", "a", "b", "c", "after"]);

    syncDispatch(
      db,
      moveProjectTreeNode({
        id: "b",
        placement: { parentId: "a", position: "last" },
      }),
    );
    syncDispatch(db, deleteProjects({ ids: ["a"] }));
    expect(treeShape(db)).toEqual(["before", "b", "c", "after"]);
  });

  test("backups keep folders and nesting", () => {
    const db = createDB();
    addFolder(db, "f");
    addProject(db, "p", "f");
    const backup = selectSync(db, { selector: getSpaceBackup, args: {} });

    const restored = createDB();
    syncDispatch(restored, loadSpaceBackup({ backup }));
    expect(treeShape(restored)).toEqual([["f", ["p"]]]);
  });

  const seedFolder = (
    db: DB,
    id: string,
    parentId: string | null,
    orderToken: string,
  ) =>
    syncDispatch(
      db,
      createProjectFolder({ folder: { id, title: id, parentId, orderToken } }),
    );

  test("moves next to siblings that share an order token", () => {
    const db = createDB();
    seedFolder(db, "a", null, "a0");
    seedFolder(db, "b", null, "a0");
    seedFolder(db, "c", null, "a1");

    syncDispatch(
      db,
      moveProjectTreeNode({
        id: "c",
        placement: { siblingId: "a", edge: "after" },
      }),
    );
    expect(treeShape(db)).toEqual(["a", "c", "b"]);
  });

  test("deletes a folder whose next sibling shares its order token", () => {
    const db = createDB();
    seedFolder(db, "a", null, "a0");
    seedFolder(db, "b", null, "a0");
    seedFolder(db, "child", "a", "a0");

    syncDispatch(db, deleteProjectFolders({ ids: ["a"] }));
    expect(treeShape(db)).toEqual(["child", "b"]);
  });

  test("moving out of a repaired cycle keeps the rest where it was shown", () => {
    const cyclic = createDB();
    seedFolder(cyclic, "a", "b", "a0");
    seedFolder(cyclic, "b", "a", "a1");
    seedFolder(cyclic, "c", null, "a2");
    expect(treeShape(cyclic)).toEqual([["a", ["b"]], "c"]);

    const acyclic = createDB();
    seedFolder(acyclic, "a", null, "a0");
    seedFolder(acyclic, "b", "a", "a1");
    seedFolder(acyclic, "c", null, "a2");

    for (const db of [cyclic, acyclic]) {
      syncDispatch(
        db,
        moveProjectTreeNode({
          id: "b",
          placement: { parentId: "c", position: "last" },
        }),
      );
    }
    expect(treeShape(cyclic)).toEqual(["a", ["c", ["b"]]]);
    expect(treeShape(cyclic)).toEqual(treeShape(acyclic));
  });
});
