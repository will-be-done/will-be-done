/* eslint-disable @typescript-eslint/await-thenable -- Bun's rejects matchers
   are thenable at runtime, despite their current type declaration. */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import {
  DB,
  execSync,
  insert,
  selectSync,
  syncDispatch,
  createAction,
  createSelector,
  selectFrom,
  v,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import {
  createSpace,
  getSpaceById,
  putSharedSpace,
  spaceRoleOf,
  spacesTable,
} from "@will-be-done/slices/user";
import { dbIdTrait } from "@will-be-done/slices/traits";
import { spaceDBConfig } from "../db/configs";
import * as databases from "../db/db";
import { accountEmailTables, emailOutboxTable } from "../email/tables";
import type { AccountEmailService } from "../email/service";
import { register, tokensTable, usersTable } from "../slices/authSlice";
import { dbsTable } from "../slices/dbSlice";
import {
  calendarSourcesBySpace,
  saveCalendarSource,
} from "../calendars/sources";
import { calendarSourcesTable } from "../calendars/tables";
import {
  DatabaseAccessDeniedError,
  ensureDatabaseAccessOrCreate,
  getSpaceRole,
  SpaceReadOnlyError,
} from "../services/databaseAccess";
import { ResourceNotFoundError } from "../services/errors";
import { InviteNotFoundError, SharingForbiddenError } from "./actions";
import {
  acceptInvite,
  changeMemberRole,
  deleteOrLeaveSpace,
  inviteMember,
  listMembers,
  listMyInvites,
  previewInvite,
  removeMember,
  renameSpace,
  transferOwnership,
} from "./service";
import { sharingTables } from "./tables";

const testAction = createAction();
const insertDb = testAction({
  name: "insertLegacyDb",
  args: { id: v.string(), userId: v.string() },
  handler: function* ({ id, userId }) {
    yield* insert(dbsTable, [{ id, type: "space", userId }]);
  },
});

const outbox = createSelector()({
  name: "testOutbox",
  args: {},
  handler: function* () {
    return yield* selectFrom(emailOutboxTable, "byDue");
  },
});

const calendarSource = (userId: string, spaceId: string) =>
  saveCalendarSource({
    source: {
      id: `${userId}-calendar`,
      userId,
      spaceId,
      kind: "ics",
      name: "Calendar",
      secret: "secret",
      calendars: "[]",
      disabledCalendarKeys: "[]",
      status: "ok",
      lastError: null,
      lastSyncedAt: null,
      nextSyncAt: 0,
      createdAt: 0,
    },
  });

const emailEnabled: AccountEmailService = {
  enabled: true,
  templateConfig: { from: "app@example.com", appUrl: "https://app.test" },
} as AccountEmailService;

describe("space sharing", () => {
  let mainDB: DB;
  const userDBs = new Map<string, DB>();
  const userDB = (userId: string) => {
    let db = userDBs.get(userId);
    if (!db) {
      db = new DB(new BptreeInmemDriver());
      execSync(db.loadTables([spacesTable]));
      userDBs.set(userId, db);
    }
    return db;
  };
  const spaceDBs = new Map<string, DB>();
  const spaceDB = (id: string) => {
    let db = spaceDBs.get(id);
    if (!db) {
      db = new DB(new BptreeInmemDriver(), {
        traits: [dbIdTrait("space", id)],
      });
      execSync(db.loadTables(spaceDBConfig(id).persistDBTables));
      spaceDBs.set(id, db);
    }
    return db;
  };
  const spaceIn = (userId: string, spaceId: string) =>
    selectSync(userDB(userId), {
      selector: getSpaceById,
      args: { id: spaceId },
    });
  const calendarOwners = () =>
    selectSync(mainDB, {
      selector: calendarSourcesBySpace,
      args: { spaceId },
    }).map((source) => source.userId);
  const signUp = (email: string) =>
    syncDispatch(mainDB, register({ email, hashedPassword: "hash" })).userId;

  let owner: string;
  let bob: string;
  let spaceId: string;

  beforeEach(async () => {
    userDBs.clear();
    spaceDBs.clear();
    mainDB = new DB(new BptreeInmemDriver());
    execSync(
      mainDB.loadTables([
        usersTable,
        tokensTable,
        dbsTable,
        calendarSourcesTable,
        ...accountEmailTables,
        ...sharingTables,
      ]),
    );
    spyOn(databases, "getHyperDB").mockImplementation(
      async (config) =>
        ({
          db:
            config.dbType === "space"
              ? spaceDB(config.dbId)
              : userDB(config.dbId),
        }) as unknown as Awaited<ReturnType<typeof databases.getHyperDB>>,
    );
    owner = signUp("ada@example.com");
    bob = signUp("bob@example.com");
    spaceId = syncDispatch(userDB(owner), createSpace({ name: "Home" })).id;
    // A space created offline is registered on first access.
    expect(await getSpaceRole(spaceId, owner, mainDB)).toBe("owner");
  });

  afterEach(() => {
    mock.restore();
  });

  const invite = (role: "admin" | "editor" | "viewer", actorId = owner) =>
    inviteMember(mainDB, undefined, {
      spaceId,
      actorId,
      email: " Bob@Example.com ",
      role,
    });

  test("spaces registered before sharing belong to their creator", async () => {
    syncDispatch(mainDB, insertDb({ id: "legacy", userId: owner }));
    expect(await getSpaceRole("legacy", owner, mainDB)).toBe("owner");
    await expect(getSpaceRole("legacy", bob, mainDB)).rejects.toThrow();
  });

  test("an invite link adds the space to the invitee's list once", async () => {
    const { token, emailSent } = await invite("viewer");
    expect(emailSent).toBe(false);
    expect(await previewInvite(mainDB, token)).toEqual({
      spaceName: "Home",
      inviterEmail: "ada@example.com",
      email: "bob@example.com",
      role: "viewer",
    });
    // Managers can copy the link again from the pending list.
    expect(
      (await listMembers(mainDB, { spaceId, userId: owner })).invites,
    ).toMatchObject([{ email: "bob@example.com", token }]);
    // The link only works for the address it was sent to.
    const carol = signUp("carol@example.com");
    await expect(
      acceptInvite(mainDB, undefined, { userId: carol, token }),
    ).rejects.toThrow("sent to bob@example.com");

    await acceptInvite(mainDB, undefined, { userId: bob, token });
    expect(spaceIn(bob, spaceId)).toMatchObject({
      name: "Home",
      role: "viewer",
    });
    expect(await getSpaceRole(spaceId, bob, mainDB)).toBe("viewer");
    expect(await previewInvite(mainDB, token)).toBeNull();
    await expect(
      acceptInvite(mainDB, undefined, { userId: bob, token }),
    ).rejects.toBeInstanceOf(InviteNotFoundError);

    const { members, invites } = await listMembers(mainDB, {
      spaceId,
      userId: bob,
    });
    expect(members.map((m) => [m.email, m.role])).toEqual([
      ["ada@example.com", "owner"],
      ["bob@example.com", "viewer"],
    ]);
    // Only managers see pending invites.
    expect(invites).toEqual([]);
  });

  test("a join that fails to update the list can be retried", async () => {
    const { token } = await invite("viewer");
    spyOn(databases, "getHyperDB").mockImplementationOnce(() =>
      Promise.reject(new Error("user database unavailable")),
    );
    await expect(
      acceptInvite(mainDB, undefined, { userId: bob, token }),
    ).rejects.toThrow("user database unavailable");

    const carol = signUp("carol@example.com");
    await expect(
      acceptInvite(mainDB, undefined, { userId: carol, token }),
    ).rejects.toBeInstanceOf(InviteNotFoundError);
    await acceptInvite(mainDB, undefined, { userId: bob, token });
    expect(spaceIn(bob, spaceId)?.role).toBe("viewer");
    expect(await previewInvite(mainDB, token)).toBeNull();
  });

  test("a half-finished join can't bring back a removed member", async () => {
    const { token } = await invite("viewer");
    spyOn(databases, "getHyperDB").mockImplementationOnce(() =>
      Promise.reject(new Error("user database unavailable")),
    );
    await expect(
      acceptInvite(mainDB, undefined, { userId: bob, token }),
    ).rejects.toThrow("user database unavailable");
    await removeMember(mainDB, { spaceId, actorId: owner, userId: bob });

    await expect(
      acceptInvite(mainDB, undefined, { userId: bob, token }),
    ).rejects.toBeInstanceOf(InviteNotFoundError);
    await expect(getSpaceRole(spaceId, bob, mainDB)).rejects.toThrow();
  });

  test("viewers read but can't write", async () => {
    await acceptInvite(mainDB, undefined, {
      userId: bob,
      token: (await invite("viewer")).token,
    });
    const access = (write: boolean) =>
      ensureDatabaseAccessOrCreate(
        { dbId: spaceId, dbType: "space", userId: bob, write },
        mainDB,
      );
    await access(false);
    await expect(access(true)).rejects.toBeInstanceOf(SpaceReadOnlyError);

    await changeMemberRole(mainDB, {
      spaceId,
      actorId: owner,
      userId: bob,
      role: "editor",
    });
    await access(true);
    expect(spaceIn(bob, spaceId)?.role).toBe("editor");
  });

  test("only owners and admins manage members, and nobody demotes the owner", async () => {
    await acceptInvite(mainDB, undefined, {
      userId: bob,
      token: (await invite("editor")).token,
    });
    const carol = signUp("carol@example.com");
    const inviteCarol = (actorId: string) =>
      inviteMember(mainDB, undefined, {
        spaceId,
        actorId,
        email: "carol@example.com",
        role: "viewer",
      });

    await expect(inviteCarol(bob)).rejects.toBeInstanceOf(
      SharingForbiddenError,
    );
    await changeMemberRole(mainDB, {
      spaceId,
      actorId: owner,
      userId: bob,
      role: "admin",
    });
    await acceptInvite(mainDB, undefined, {
      userId: carol,
      token: (await inviteCarol(bob)).token,
    });
    await expect(
      changeMemberRole(mainDB, {
        spaceId,
        actorId: bob,
        userId: owner,
        role: "viewer",
      }),
    ).rejects.toBeInstanceOf(SharingForbiddenError);
    await expect(
      removeMember(mainDB, { spaceId, actorId: bob, userId: owner }),
    ).rejects.toBeInstanceOf(SharingForbiddenError);
    await expect(inviteCarol(bob)).rejects.toThrow("already a member");
  });

  test("a rename reaches every member's list; only owners and admins rename", async () => {
    await acceptInvite(mainDB, undefined, {
      userId: bob,
      token: (await invite("editor")).token,
    });
    await expect(
      renameSpace(mainDB, { spaceId, userId: bob, name: "Bob's" }),
    ).rejects.toBeInstanceOf(SharingForbiddenError);
    expect(spaceIn(owner, spaceId)?.name).toBe("Home");

    await renameSpace(mainDB, { spaceId, userId: owner, name: "Family" });
    expect(spaceIn(owner, spaceId)?.name).toBe("Family");
    expect(spaceIn(bob, spaceId)).toMatchObject({
      name: "Family",
      role: "editor",
    });
  });

  test("removing or leaving takes the space out of the member's list", async () => {
    await acceptInvite(mainDB, undefined, {
      userId: bob,
      token: (await invite("editor")).token,
    });
    syncDispatch(mainDB, calendarSource(bob, spaceId));
    syncDispatch(mainDB, calendarSource(owner, spaceId));
    await removeMember(mainDB, { spaceId, actorId: owner, userId: bob });
    expect(spaceIn(bob, spaceId)).toBeUndefined();
    expect(calendarOwners()).toEqual([owner]);
    await expect(getSpaceRole(spaceId, bob, mainDB)).rejects.toBeInstanceOf(
      DatabaseAccessDeniedError,
    );

    await acceptInvite(mainDB, undefined, {
      userId: bob,
      token: (await invite("editor")).token,
    });
    await deleteOrLeaveSpace(mainDB, { spaceId, userId: bob, action: "leave" });
    expect(spaceIn(bob, spaceId)).toBeUndefined();
    expect(spaceIn(owner, spaceId)).toBeDefined();
  });

  test("demoting a member to viewer disconnects their calendars", async () => {
    await acceptInvite(mainDB, undefined, {
      userId: bob,
      token: (await invite("editor")).token,
    });
    syncDispatch(mainDB, calendarSource(bob, spaceId));
    await changeMemberRole(mainDB, {
      spaceId,
      actorId: owner,
      userId: bob,
      role: "admin",
    });
    expect(calendarOwners()).toContain(bob);

    await changeMemberRole(mainDB, {
      spaceId,
      actorId: owner,
      userId: bob,
      role: "viewer",
    });
    expect(calendarOwners()).not.toContain(bob);
    expect(spaceRoleOf(spaceIn(bob, spaceId)!)).toBe("viewer");
  });

  test("a removal that fails to disconnect calendars can be retried", async () => {
    await acceptInvite(mainDB, undefined, {
      userId: bob,
      token: (await invite("editor")).token,
    });
    syncDispatch(mainDB, calendarSource(bob, spaceId));
    spyOn(databases, "getHyperDB").mockImplementationOnce(() =>
      Promise.reject(new Error("space database unavailable")),
    );
    await expect(
      removeMember(mainDB, { spaceId, actorId: owner, userId: bob }),
    ).rejects.toThrow("space database unavailable");

    await removeMember(mainDB, { spaceId, actorId: owner, userId: bob });
    expect(calendarOwners()).toEqual([]);
    expect(spaceIn(bob, spaceId)).toBeUndefined();
  });

  test("leaving never deletes a space its caller now owns", async () => {
    await acceptInvite(mainDB, undefined, {
      userId: bob,
      token: (await invite("editor")).token,
    });
    await transferOwnership(mainDB, { spaceId, actorId: owner, userId: bob });
    await expect(
      deleteOrLeaveSpace(mainDB, { spaceId, userId: bob, action: "leave" }),
    ).rejects.toBeInstanceOf(SharingForbiddenError);
    expect(await getSpaceRole(spaceId, owner, mainDB)).toBe("admin");
  });

  test("transferring ownership swaps the roles; the owner deletes for everyone", async () => {
    await acceptInvite(mainDB, undefined, {
      userId: bob,
      token: (await invite("editor")).token,
    });
    await transferOwnership(mainDB, { spaceId, actorId: owner, userId: owner });
    expect(spaceRoleOf(spaceIn(owner, spaceId)!)).toBe("owner");

    await transferOwnership(mainDB, { spaceId, actorId: owner, userId: bob });
    expect(await getSpaceRole(spaceId, bob, mainDB)).toBe("owner");
    expect(await getSpaceRole(spaceId, owner, mainDB)).toBe("admin");
    expect(spaceIn(owner, spaceId)?.role).toBe("admin");

    await deleteOrLeaveSpace(mainDB, {
      spaceId,
      userId: bob,
      action: "delete",
    });
    expect(spaceIn(owner, spaceId)).toBeUndefined();
    expect(spaceIn(bob, spaceId)).toBeUndefined();

    // A device that still lists the deleted space must not claim it.
    syncDispatch(
      userDB(owner),
      putSharedSpace({ id: spaceId, name: "Home", role: "admin" }),
    );
    await expect(getSpaceRole(spaceId, owner, mainDB)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    syncDispatch(
      userDB(bob),
      putSharedSpace({ id: spaceId, name: "Home", role: "owner" }),
    );
    await expect(getSpaceRole(spaceId, bob, mainDB)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  test("in-app invites go to the verified address and email the link", async () => {
    const { token, emailSent } = await inviteMember(mainDB, emailEnabled, {
      spaceId,
      actorId: owner,
      email: "bob@example.com",
      role: "editor",
    });
    expect(emailSent).toBe(true);
    const [job] = selectSync(mainDB, { selector: outbox, args: {} });
    const payload = JSON.parse(job!.payload!) as { to: string; text: string };
    expect(payload.to).toBe("bob@example.com");
    expect(payload.text).toContain(
      `https://app.test/invite#token=${encodeURIComponent(token)}`,
    );

    // Bob has not verified his address while email is on.
    expect(await listMyInvites(mainDB, emailEnabled, bob)).toEqual([]);
    const [pending] = await listMyInvites(mainDB, undefined, bob);
    expect(pending).toMatchObject({
      spaceName: "Home",
      inviterEmail: "ada@example.com",
      role: "editor",
    });

    const carol = signUp("carol@example.com");
    await expect(
      acceptInvite(mainDB, undefined, { userId: carol, inviteId: pending!.id }),
    ).rejects.toBeInstanceOf(InviteNotFoundError);
    await acceptInvite(mainDB, undefined, {
      userId: bob,
      inviteId: pending!.id,
    });
    expect(await getSpaceRole(spaceId, bob, mainDB)).toBe("editor");
  });
});
