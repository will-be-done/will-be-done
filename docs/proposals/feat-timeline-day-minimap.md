# Daily task counts for the timeline minimap

## Problem

The minimap shows todo and done counts for about 300 days. Today it reads
them through `datedEntriesByDates`, which loads every DailyEntry and every
full Task row, rich-text docs included, for those days. A re-run costs 11–34 ms
in memory with 5–15 tasks a day, and the first run loads every one of those
rows from disk. Editing any task in range re-runs it, even when only its title
changed.

## Scope

- A derived, per-replica table of scheduled task counts per date, kept by a
  change hook.
- A space migration that fills it for existing databases.
- The minimap reads it with one bounded range scan.

Out of scope: counting template occurrences (projected tasks; decided, they
never count in the minimap), exposing the
counts in the v1 API, and other views using them.

## Decisions

- **Table `daily_task_counts`: `{ id, todo, done }`, `id` = `yyyy-MM-dd`.**
  The id sorts by date, so `byIds` serves the range scan with no extra index.
- **Not syncable; each replica derives its own**, like `scheduled_todo_tasks`
  and the search index. Syncing it would ship derived data and conflict.
- **Recompute a touched day from its source rows; don't apply deltas.** It
  stays exact when another tab or an incoming sync applies the same change
  twice.
- **Hook triggers.** Task insert, delete, or `state` change; DailyEntry
  insert, delete, or move to another list; DailyList insert or delete. A task
  write that keeps `state` (title, content, order) costs one comparison.
- **Days with no tasks have no row**, so the table only holds days with tasks.
- **A done task counts on its scheduled day** (its DailyEntry's list), not
  the day it was completed, matching the columns.
- **Same hook on web and API.** Both already install
  `installProjectTaskStatsHooks`; the shared code shouldn't need to know
  which side it runs on, so the table loads on both.
- **Migration `daily-task-counts-v1`** rebuilds the table once per space,
  following `migrateScheduledTodoTasks`. Existing local data and old synced
  clients need nothing else, since the table never syncs.

## Open questions

None.

## Surfaces

- **Web:** the minimap reads the new selector.
- **API:** the hook and migration run there too, with no new endpoint.
- **Offline and sync:** derived per replica from synced rows.
- **Docs:** extend the derived-table note in `docs/sync.md` or `docs/search.md`
  only if the hook adds a trap the code can't show.
