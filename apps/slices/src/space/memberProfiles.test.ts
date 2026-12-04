import { expect, it } from "vitest";
import { DB, execSync, selectSync, syncDispatch } from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { memberProfiles, recordMemberProfile } from "./memberProfiles";
import { memberProfilesTable } from "./tables";

it("keeps one row per member with their current email", () => {
  const db = new DB(new BptreeInmemDriver());
  execSync(db.loadTables([memberProfilesTable]));
  const record = (userId: string, email: string) =>
    syncDispatch(db, recordMemberProfile({ userId, email }));

  record("ada", "ada@example.com");
  record("bob", "bob@example.com");
  record("ada", "ada@new.example.com");

  expect(selectSync(db, { selector: memberProfiles, args: {} })).toEqual([
    { type: "memberProfile", id: "ada", email: "ada@new.example.com" },
    { type: "memberProfile", id: "bob", email: "bob@example.com" },
  ]);
});
