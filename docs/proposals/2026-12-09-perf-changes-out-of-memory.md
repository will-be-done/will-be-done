# Changes out of memory

## Problem

Every space tab preloads all of `changes`: one record per entity ever created,
tombstones included, never discarded. On the 2,850-task space it is 6,038 rows /
6.7 MB, more than all domain tables (4.5 MB), and it only grows. Each write reads
it twice (`syncChangeHooks.ts`): the latest cursor, only to observe a clock, and
the row's own record. A storage read there costs tens of ms on iPhone. The
deferred preload (#216) leaves a gap: a local edit before it ends, to a row
another tab changed, pairs that tab's stored clocks with this tab's stale values.

## Findings

- A field clock is ~70 B, ~60% of a record. Compaction would halve `changes`,
  but preload would still grow with history.
- Backups hold live rows only; the tombstone share is unmeasured. Unschedule
  and unstash delete uuidv7 entries, so real spaces collect tombstones.
- The per-write cursor read is redundant once preloaded: it reads the tab's own
  memory, whose clocks the tab already observed. Cross-tab upload order comes
  from the receiving merge restamping `updatedAt`.
- Merges and edits pair a record's clocks with a row's values; both must come
  from one snapshot.

## Scope

In: space stores in the web client (desktop included), the popup store, two
HyperDB features, `docs/sync.md`. Out: user DB (small), server, wire format,
clock compaction, interval preloading of domain tables (next branch).

## Decisions

1. No per-write cursor read. The clock observes the persisted clock at startup,
   every received clock, and the edited record's clocks before stamping, so an
   edit always beats the clocks it overwrites.
2. `changes` leaves the preload; domain tables stay preloaded. Records are read
   with their row in one storage read (HyperDB `refresh`).
3. When a view reads rows, their records load in the background with a fresh
   read of each row; a differing stored row replaces the cached one. A write
   whose record is not loaded reads it from storage (rare slow path).
4. The `changes` id set stays in memory, so a new ID knows it has no record
   without storage.
5. For an entity whose record is not loaded, storage wins: a cross-tab merge
   first reloads its row and record. The leader then stamps a receipt clock on
   each received record its merge left at the sender's `updatedAt`, and
   observes every frozen cursor. Not a cursor bound: followers cache the sync
   state stale, so only the leader's view of the cursor is current.
6. HyperDB features ship as a hyperdb release first, as `pageSize` did.
7. Next branch: preload domain tables by index interval (todo tasks per
   section, recent days), reusing 2–5.

## Open questions

None.

## Surfaces

Web and desktop (same client); the popup store's clock. Offline and sync:
`docs/sync.md` clock rule and cross-window visibility, with cross-tab
convergence, upload-after-restamp, and #216-gap tests. v1 API and server
untouched.
