import { expect, it } from "vitest";
import { DB, execSync, selectSync, syncDispatch } from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import {
  agentProfiles,
  memberProfiles,
  recordAgentProfile,
  recordMemberProfile,
} from "./memberProfiles";
import { agentProfilesTable, memberProfilesTable } from "./tables";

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

it("keeps one row per agent with its current name", () => {
  const db = new DB(new BptreeInmemDriver());
  execSync(db.loadTables([agentProfilesTable]));
  const record = (agentId: string, name: string) =>
    syncDispatch(db, recordAgentProfile({ agentId, userId: "ada", name }));

  record("claude", "Claude");
  record("cursor", "Cursor");
  record("claude", "Claude Desktop");

  expect(selectSync(db, { selector: agentProfiles, args: {} })).toEqual([
    {
      type: "agentProfile",
      id: "claude",
      userId: "ada",
      name: "Claude Desktop",
    },
    { type: "agentProfile", id: "cursor", userId: "ada", name: "Cursor" },
  ]);
});
