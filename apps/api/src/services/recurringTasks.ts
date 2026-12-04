import { asyncDispatch } from "@will-be-done/hyperdb";
import { generateTasksFromTemplates } from "@will-be-done/slices/space";
import { getEnvConfig } from "../env";
import type { getSpaceDatabase } from "./databaseAccess";

// Per process, not synced: a recurrence check is only an optimization, and a
// synced checkpoint would make every check a write that every device downloads.
const lastRecurrenceCheckAt = new WeakMap<object, number>();

export async function generateDueRecurringTasks(
  db: Awaited<ReturnType<typeof getSpaceDatabase>>,
): Promise<void> {
  const now = Date.now();
  const lastCheckAt = lastRecurrenceCheckAt.get(db);
  if (
    lastCheckAt !== undefined &&
    now - lastCheckAt < getEnvConfig().WBD_TASK_GENERATION_INTERVAL_MS
  ) {
    return;
  }
  lastRecurrenceCheckAt.set(db, now);

  // Reads every template of the space; a space holds tens of templates and
  // each one checks at most two weeks of occurrences.
  await asyncDispatch(db, generateTasksFromTemplates({ toDate: now }));
}
