# Comments on tasks, notes, and mindmap topics

## Problem

An item has one description. There is nowhere to leave dated remarks on it,
and in a shared space no record of who said what.

## Scope

- Comments on Tasks, TaskTemplates, Notes, and mindmap topics (central topic
  included): add, edit, delete with undo, one level of replies, oldest first.
- Each comment shows its author ("You" or the member's email), its date, and
  "edited" once changed.
- Details panel and item page; v1 API list/create/update/delete with E2E tests.

Out of scope: search, comment counts on cards, mentions and notifications,
files inside comments, copying comments on duplicate or paste.

## Decisions

- Synced `comments` table: item parent type and ID, rich text, `createdAt`,
  optional `replyToId`, `editedAt`, `createdBy`, `createdByAgent`. Reason: rows
  of their own survive ID-replacing conversions, and replies keep the item as
  parent, so every item cascade covers them.
- Parents are the attachment parent types (`attachmentParentExists`). Reason:
  the items that own files; task/note nodes use their item's.
- Rich text (`registerRichTextFields`). Reason: edits merge like descriptions.
- Author from `createdByField()`, kept on conversion and backup; imports
  without one belong to the importer. Reason: same as other creator fields.
- Conversions and a cut of topics into another mindmap move comments;
  unlinking to a topic and copy-paste don't. Reason: comments follow the item.
- Trash keeps comments until purge; hard deletes, topic removal, and
  `deleteMindmap` delete them. A topic with comments is not auto-discarded.
- Sync version 14 (unreleased, so new fields need no further bump); backup
  gains optional `comments`.
- Replies are one level: replying to a reply answers its top-level comment.
  Reason: deep nesting does not fit the side panel. Threads stay expanded.
- Hover shows Reply, Edit, and Delete. Only Edit makes the text editable;
  Escape or leaving ends editing. Reply opens a box under the thread.
- Deleting a comment deletes its replies, with one undo. Clearing a comment's
  text and leaving it deletes it the same way.
- A reply whose comment is gone (concurrent delete) is hidden in the apps and
  the API list, and dropped on backup import.
- Any text change after creation sets `editedAt`, from the apps or the API.
- Any member who can edit may edit or delete any comment. Reason: the server
  does not verify authors. Viewers get no Reply, Edit, Delete, or comment box.
- Text that derives empty Markdown is refused; the API answers 400.
- API exposes `createdBy`, `replyToId`, and `editedAt`; not `createdByAgent`.
- The web client does not preload `comments`. They load in their own
  component, and the side panel reads them only for the item the pointer or
  focus has reached, as for the mindmaps row.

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
