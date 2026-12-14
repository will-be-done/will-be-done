# Nested projects and folders in the sidebar

## Problem

Projects are one flat list ordered by `orderToken`. With many projects the
sidebar gets long and there is no way to group related work.

## Scope

- A new **ProjectFolder**: a titled container with no tasks or sections.
- Folders hold folders and projects; projects can hold sub-projects. Any depth.
- Sidebar: tree with expand/collapse, drag to reorder and to nest, create
  folder, rename, delete. Folders show summed todo/overdue counts.
- Move dialog and quick add show nesting (indented or as a path).
- v1 API: `parentId` on projects, folder CRUD, E2E tests.

Out of scope: TickTick folder import, mindmap or timeline grouping by folder,
nesting the inbox, synced collapse state.

## Decisions

- `project_folders` table `{id, title, parentId, orderToken, createdAt}`;
  projects get optional `parentId` (absent = root). Optional so existing rows
  stay readable; same reason as mindmap `noteId`.
- `parentId` points at a folder or a project. Folders and projects under one
  parent share one order space; a new `byParentOrder` index on each table and
  an in-memory merge of two small bounded lists. Reason: one sibling list, no
  separate "folders first" rule.
- Tree repair on read, as in `buildMindmapTree`: a missing parent or the inbox
  as parent makes a node a root, a parent cycle breaks at its smallest ID.
  Reason: concurrent moves merge per field and can make cycles; no merge rules.
- Deleting a folder or a parent project lifts its children into its place
  under its parent. Reason: never lose projects through a container delete.
- Collapse state is per device in localStorage. Reason: no sync noise.
- The inbox stays outside the tree and cannot be a parent or a child.
- Sync version 12: a new table and a field an older client cannot preserve.
  Backup gains `projectFolders` and project `parentId` (optional on load).
- Sidebar drop: top/bottom quarter places before/after, middle half nests
  (last child). Tasks dropped on a folder are refused.

- Folders have a title and a fixed folder glyph; no icon or color fields.
  Reason: optional fields can be added later without a migration.
- Counts: a collapsed folder or parent project shows its subtree total; an
  expanded one shows only its own tasks (folders: none), since children show
  theirs.
- Folder delete is permanent with the existing undo toast, like project
  delete. Reason: children are lifted, so only an empty row goes.

## Open questions

None.

## Surfaces

- Entry points: sidebar (drag, context menu), move dialog, quick add, project
  page header (breadcrumb path).
- Surfaces: web/desktop, v1 API (`apps/api/src/http/v1/projects.ts`, new
  folders routes).
- Reverse states: un-nest by dragging to root or `parentId: null` in the API;
  delete folder lifts children.
- Offline and sync: new syncable table, version bump, `docs/sync.md` version
  note, backup round-trip.
- Docs: `docs/sync.md` version paragraph; public user docs projects section.
