# Search comments and recurring templates

## Problem

Search finds Tasks, Notes, and mindmap topics. What was said in a comment, and
recurring templates, can't be found, neither in the app nor by an assistant
through MCP `search`.

## Scope

- Index TaskTemplates (title and description) and Comments (text) in the
  per-replica search index.
- The app's search dialog shows both: a template opens its page; a comment
  shows its text with "on <item>" and opens its item, or its topic on the map.
- MCP `search` lists template lines and comment lines naming their item.

Out of scope: checklist items, projects, and the v1 `search` endpoint, which
keeps returning tasks, notes, and topics only (its result schema is a public
contract).

## Decisions

- Comments index as content with an empty title, so a title match outranks a
  comment that mentions the same word.
- A comment on a done task ranks with done items; a comment whose item or map
  is gone is dropped at query time, like topics of a deleted map.
- A comment on a sensitive item is blurred in the dialog, and its item's
  title is shown as "a private item".
- `searchIndexMigrationId` moves to `search-index-v4`, so every replica
  rebuilds once and picks up existing templates and comments. The index is
  derived and unsynced: no sync version bump.

## Open questions

- Should v1 `search` return template and comment results too? It would widen
  the response union, which strict clients may reject.

## Surfaces

Web search dialog; MCP `search`; server and browser index hooks and the
rebuild; `docs/search.md`; public feature docs (search section).
