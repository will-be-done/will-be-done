# Index search after the writing transaction (web)

## Problem

On iPhone, adding a task lags about 100 ms. The search hook reads `search_docs`,
`search_tokens`, and `search_stats` from IndexedDB inside the action, because
those tables are uncached in HybridDB, so the action cannot commit to memory
until storage answers. Every indexed write also rewrites the one stats row, so
quick successive writes wait for the previous flush. Typed titles and
descriptions take the same path.

## Scope

Web and desktop only. The server keeps indexing inside the transaction (no
memory cache, so nothing to gain). The popup keeps calling
`applySearchIndexOps`. Out of scope: skipping empty docs, ranking changes.

## Decisions

- A non-syncable `search_queue` row `{id, docId, docType}` per enqueue,
  written by the web hook. It stays in memory, so the hook's insert never
  reads storage, and it persists with the item, so a crash is recovered.
  HybridDB write transactions hold one lock and every upsert reads the old row,
  so any search-table write through HybridDB would read storage under it.
- A per-tab indexer drains the queue in batches of 200: it waits for
  persistence, then reads the items and the index and writes the index in one
  `persistentDB` transaction, outside HybridDB's lock. Storage is the truth
  all tabs share, so a stale cached row cannot regress the index.
- It deletes only the queue rows it read, each with its own ID, so an edit made
  during a drain, or by another tab, stays queued.
- Cross-tab merges enqueue too. This removes the `cross-tab` skip, fixes the
  stale index after concurrent edits to different fields, and recovers a tab
  that crashed after persisting but before draining.
- The index write bypasses selector reactivity, so the indexer signals an open
  search dialog to refetch.
- No empty-doc skip: it would change indexed content and force a rebuild.

## Surfaces

Web, desktop (same store), popup (unchanged), v1 search (server unchanged),
sync download, backup restore, and undo (all go through the hook), rebuild
(shared indexing core), docs/search.md and docs/sync.md.
