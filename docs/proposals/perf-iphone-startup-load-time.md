# Instant space startup

## Problem

Opening a space on an iPhone PWA takes 2–3 s. A warm reload in Chromium at 4×
CPU throttle, on a real 2,850-task backup, paints the day after ~900 ms; 60%
of it is the blocking preload, which reads every row of `changes` (6,038
rows, 6.7 MB) and the domain tables (~4.5 MB) from IndexedDB before the first
render. The first page needs a few dozen of those rows.

## Scope

In: when the space preload runs, what waits for it, and JavaScript the first
page loads but does not run. Out: the shape of change records, index-only
preloading in HyperDB, a cached HTML shell.

## Decisions

- The first page renders from storage through HybridDB; the space preload runs
  after the page's reads settle. HybridDB already serves uncached reads.
- "Settled" means two frames, then 50 ms without a read falling through to
  storage, capped at 3 s. It adapts to slow devices; a fixed delay does not.
- The preload reads all of `changes` before the domain tables, so the tab's
  cache matches storage when it ends.
- It loads in pages of 500 rows (`pageSize`, will-be-done/hyperdb#48) and
  releases the DB lock between them. A single lock hold made taps wait
  ~690 ms after paint at 4× CPU; pages bring it to ~50–85 ms.
- Cross-tab merges and the sync loop wait for the preload. A merge diffs
  against in-memory `changes` (docs/sync.md).
- A store that never synced preloads at once: it is empty, and the initial
  sync gate needs the loop.
- The tiptap editor, the SQLite driver, and the HyperDB devtool load lazily.

## Measured (warm reload, real app, same data)

|        | unthrottled | 4× CPU  |
| ------ | ----------- | ------- |
| before | ~335 ms     | ~900 ms |
| after  | ~120 ms     | ~350 ms |

Worst wait for the DB lock after paint: ~690 ms → ~50–85 ms at 4× CPU,
≤30 ms unthrottled.

## Open questions

1. Accept the remaining gap: a local edit before the preload ends, to a row
   another tab changed after this tab read it, takes the other tab's field
   clocks with this tab's stale values. Closing it needs HybridDB to load a
   row's change record with the row.

## Surfaces

Web and desktop (same client). The v1 API and server are untouched. Offline
and sync: covered above; docs/sync.md updated.
