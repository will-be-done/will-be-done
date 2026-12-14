# Comments on tasks, notes, and mindmap topics

## Problem

An item has one description. There is nowhere to leave dated remarks on it,
and in a shared space no record of who said what.

## Scope

- Comments on Tasks, TaskTemplates, Notes, and mindmap topics (the central
  topic included): add, edit, delete with undo, oldest first.
- Each comment records its author and shows "You" or the member's email.
- Details panel and item page; v1 API list/create/update/delete with E2E tests.

Out of scope: search, comment counts on cards, mentions and notifications,
files inside comments, copying comments on duplicate or paste, threads.

## Decisions

- New synced `comments` table: parent type and ID, rich text, `createdAt`,
  optional `createdBy` and `createdByAgent`; indexed by parent, then
  `createdAt` and `id`. Reason: rows of their own survive ID-replacing
  conversions.
- Parents are the attachment parent types, checked by `attachmentParentExists`.
  Reason: same set of items that own files; task/note nodes use their item's.
- Text is rich text (`registerRichTextFields`, kind `content`). Reason:
  concurrent edits merge like descriptions.
- Author comes from `createdByField()` and is kept on conversion and backup;
  imported comments without one belong to the importer. No backfill: the table
  is new. Reason: same rules as every other creator field.
- Conversions (task <-> note, task <-> template, topic -> item) move comments.
  Unlinking an item to a topic does not copy them. Reason: comments follow the
  item, not the node.
- Trash keeps comments until purge; hard deletes, topic removal, and
  `deleteMindmap` delete them. A topic with comments is not auto-discarded.
- Sync version 14; backup gains optional `comments`. Reason: an older client
  cannot apply a new table.
- API exposes `createdBy` only, not `createdByAgent`, like other resources.
- Any member who can edit may edit or delete any comment. Reason: tasks and
  descriptions work the same way, and the server does not verify authors.
- Viewers see comments but not the comment box or delete buttons. Reason:
  their writes are refused anyway.
- The web client does not preload `comments`; they load from storage. The
  list reads them without suspending, so the rest of the details panel opens
  at once and comments appear when the read finishes. Delete and conversion
  cascades also read them from storage.

## Open questions

None.

## Surfaces

- Entry points: details panel and item page for tasks, notes, templates, and
  topics; conversions from lists, menus, and the mindmap.
- Surfaces: web/desktop; v1 API (`apps/api/src/http/v1/comments.ts`).
- Reverse states: edit, delete with undo, trash restore brings comments back.
- Offline and sync: syncable table, version 14, backup round-trip.
- Docs: `docs/sync.md` version note, `docs/mindmap.md` topic rules, public
  features page.
