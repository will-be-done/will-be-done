import { selectFrom, upsert, v } from "@will-be-done/hyperdb";
import { action, selector } from "../builders";
import {
  memberProfilesTable,
  memberProfileType,
  type MemberProfile,
} from "./tables";

// One row per user who has used the space, so a small collection.
export const memberProfiles = selector({
  name: "memberProfiles",
  args: {},
  handler: function* () {
    return (yield* selectFrom(memberProfilesTable, "byIds")) as MemberProfile[];
  },
});

// Unchanged rows are skipped: this runs on every sync session.
export const recordMemberProfile = action({
  name: "recordMemberProfile",
  args: { userId: v.string(), email: v.string() },
  handler: function* ({ userId, email }) {
    const current = yield* selectFrom(memberProfilesTable, "byId")
      .where((q) => q.eq("id", userId))
      .first();
    if (current?.email === email) return;
    yield* upsert(memberProfilesTable, [
      { type: memberProfileType, id: userId, email },
    ]);
  },
});
