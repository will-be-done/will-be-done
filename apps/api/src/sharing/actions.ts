import {
  deleteRows,
  insert,
  selectFrom,
  upsert,
  v,
} from "@will-be-done/hyperdb";
import { action, selector } from "../builders";
import { dbsTable } from "../slices/tables";
import { getDbById } from "../slices/dbSlice";
import { getUserByNormalizedEmail } from "../slices/authSlice";
import { usersTable, type User } from "../slices/tables";
import { enqueueEmail } from "../email/actions";
import type { EmailPayload } from "../email/templates";
import { canManage } from "@will-be-done/slices/user";
import { BadRequestError, ConflictError } from "../services/errors";
import {
  spaceInvitesTable,
  spaceMembersTable,
  spacePublicLinksTable,
  spaceRole,
  type InviteRole,
  type SpaceInvite,
  type SpaceMember,
  type SpacePublicLink,
  type SpaceRole,
} from "./tables";

export const INVITE_TTL_MS = 7 * 24 * 3_600_000;

export class SharingForbiddenError extends Error {
  constructor(message = "You can't manage members of this space") {
    super(message);
    this.name = "SharingForbiddenError";
  }
}

export class InviteNotFoundError extends Error {
  constructor() {
    super("This invite is invalid or has expired");
    this.name = "InviteNotFoundError";
  }
}

const memberId = (spaceId: string, userId: string) => `${spaceId}:${userId}`;

const inviteRole = v.union(
  v.literal("admin"),
  v.literal("editor"),
  v.literal("viewer"),
);

export const getUsersByIds = selector({
  name: "getUsersByIds",
  args: { ids: v.array(v.string()) },
  handler: function* ({ ids }) {
    if (ids.length === 0) return [] as User[];
    return (yield* selectFrom(usersTable, "byId").where((q) =>
      ids.map((id) => q.eq("id", id)),
    )) as User[];
  },
});

export const getSpaceMember = selector({
  name: "getSpaceMember",
  args: { spaceId: v.string(), userId: v.string() },
  handler: function* ({ spaceId, userId }) {
    return (yield* selectFrom(spaceMembersTable, "byId")
      .where((q) => q.eq("id", memberId(spaceId, userId)))
      .first()) as SpaceMember | undefined;
  },
});

export const listSpaceMembers = selector({
  name: "listSpaceMembers",
  args: { spaceId: v.string() },
  handler: function* ({ spaceId }) {
    return (yield* selectFrom(spaceMembersTable, "bySpaceId").where((q) =>
      q.eq("spaceId", spaceId),
    )) as SpaceMember[];
  },
});

// The registration row names the owner, including for spaces from before
// sharing.
export const getSpaceOwners = selector({
  name: "getSpaceOwners",
  args: { spaceIds: v.array(v.string()) },
  handler: function* ({ spaceIds }) {
    if (spaceIds.length === 0) return [];
    const dbs = yield* selectFrom(dbsTable, "byIdTypes").where((q) =>
      spaceIds.map((id) => q.eq("id", id).eq("type", "space")),
    );
    return dbs.map((db) => ({ spaceId: db.id, userId: db.userId }));
  },
});

export const listSpaceInvites = selector({
  name: "listSpaceInvites",
  args: { spaceId: v.string() },
  handler: function* ({ spaceId }) {
    return (yield* selectFrom(spaceInvitesTable, "bySpaceEmail").where((q) =>
      q.eq("spaceId", spaceId),
    )) as SpaceInvite[];
  },
});

export const listInvitesForEmail = selector({
  name: "listInvitesForEmail",
  args: { email: v.string(), now: v.number() },
  handler: function* ({ email, now }) {
    const invites = (yield* selectFrom(spaceInvitesTable, "byEmail").where(
      (q) => q.eq("email", email),
    )) as SpaceInvite[];
    return invites.filter((invite) => invite.expiresAt > now);
  },
});

export const getInviteByTokenHash = selector({
  name: "getInviteByTokenHash",
  args: { tokenHash: v.string(), now: v.number() },
  handler: function* ({ tokenHash, now }) {
    const invite = (yield* selectFrom(spaceInvitesTable, "byTokenHash")
      .where((q) => q.eq("tokenHash", tokenHash))
      .first()) as SpaceInvite | undefined;
    return invite && invite.expiresAt > now ? invite : undefined;
  },
});

export const getPublicLink = selector({
  name: "getSpacePublicLink",
  args: { spaceId: v.string() },
  handler: function* ({ spaceId }) {
    return (yield* selectFrom(spacePublicLinksTable, "byId")
      .where((q) => q.eq("id", spaceId))
      .first()) as SpacePublicLink | undefined;
  },
});

export const getPublicLinkByTokenHash = selector({
  name: "getSpacePublicLinkByTokenHash",
  args: { tokenHash: v.string() },
  handler: function* ({ tokenHash }) {
    return (yield* selectFrom(spacePublicLinksTable, "byTokenHash")
      .where((q) => q.eq("tokenHash", tokenHash))
      .first()) as SpacePublicLink | undefined;
  },
});

// Turning a link on always makes a new token, so it also replaces a leaked one.
export const enablePublicLink = action({
  name: "enableSpacePublicLink",
  args: {
    spaceId: v.string(),
    actorId: v.string(),
    token: v.string(),
    tokenHash: v.string(),
    now: v.number(),
  },
  handler: function* ({ spaceId, actorId, token, tokenHash, now }) {
    yield* requireManager(spaceId, actorId);
    yield* upsert(spacePublicLinksTable, [
      { id: spaceId, token, tokenHash, createdBy: actorId, createdAt: now },
    ]);
  },
});

export const disablePublicLink = action({
  name: "disableSpacePublicLink",
  args: { spaceId: v.string(), actorId: v.string() },
  handler: function* ({ spaceId, actorId }) {
    yield* requireManager(spaceId, actorId);
    if (yield* getPublicLink({ spaceId }))
      yield* deleteRows(spacePublicLinksTable, [spaceId]);
  },
});

// Spaces registered before sharing have only a `dbs` row; its user becomes
// the owner on first access. A space the user created offline is registered
// here when `register` is set.
export const resolveSpaceRole = action({
  name: "resolveSpaceRole",
  args: {
    spaceId: v.string(),
    userId: v.string(),
    register: v.boolean(),
    now: v.number(),
  },
  handler: function* ({ spaceId, userId, register, now }) {
    const member = yield* getSpaceMember({ spaceId, userId });
    if (member) return member.role as SpaceRole | null;

    const db = yield* getDbById({ id: spaceId, type: "space" });
    if (db && (db.userId !== userId || db.deletedAt)) return null;
    if (!db) {
      if (!register) return null;
      yield* insert(dbsTable, [{ id: spaceId, type: "space", userId }]);
    }
    yield* insert(spaceMembersTable, [
      {
        id: memberId(spaceId, userId),
        spaceId,
        userId,
        role: "owner",
        createdAt: now,
      },
    ]);
    return "owner" as SpaceRole | null;
  },
});

function* requireManager(spaceId: string, actorId: string) {
  const actor = yield* getSpaceMember({ spaceId, userId: actorId });
  if (!actor || !canManage(actor.role)) throw new SharingForbiddenError();
  return actor;
}

function* requireMember(spaceId: string, userId: string) {
  const member = yield* getSpaceMember({ spaceId, userId });
  if (!member) throw new BadRequestError("This person is not a member");
  return member;
}

export const createInvite = action({
  name: "createSpaceInvite",
  args: {
    spaceId: v.string(),
    actorId: v.string(),
    email: v.string(),
    role: inviteRole,
    token: v.string(),
    tokenHash: v.string(),
    id: v.string(),
    now: v.number(),
    emailPayload: v.optional(v.pass<EmailPayload>()),
  },
  handler: function* ({
    spaceId,
    actorId,
    email,
    role,
    token,
    tokenHash,
    id,
    now,
    emailPayload,
  }) {
    yield* requireManager(spaceId, actorId);
    const user = yield* getUserByNormalizedEmail({ email });
    if (user && (yield* getSpaceMember({ spaceId, userId: user.id })))
      throw new ConflictError("This person is already a member");

    // One live invite per address: inviting again replaces the link.
    const previous = yield* selectFrom(spaceInvitesTable, "bySpaceEmail").where(
      (q) => q.eq("spaceId", spaceId).eq("email", email),
    );
    if (previous.length)
      yield* deleteRows(
        spaceInvitesTable,
        previous.map((invite) => invite.id),
      );

    const invite: SpaceInvite = {
      id,
      spaceId,
      email,
      role,
      token,
      tokenHash,
      invitedBy: actorId,
      createdAt: now,
      expiresAt: now + INVITE_TTL_MS,
    };
    yield* insert(spaceInvitesTable, [invite]);
    if (emailPayload)
      yield* enqueueEmail("spaceInvite", emailPayload, now, invite.expiresAt);
    return invite;
  },
});

export const revokeInvite = action({
  name: "revokeSpaceInvite",
  args: { spaceId: v.string(), actorId: v.string(), inviteId: v.string() },
  handler: function* ({ spaceId, actorId, inviteId }) {
    yield* requireManager(spaceId, actorId);
    const invite = yield* selectFrom(spaceInvitesTable, "byId")
      .where((q) => q.eq("id", inviteId))
      .first();
    if (!invite || invite.spaceId !== spaceId) return false;
    yield* deleteRows(spaceInvitesTable, [inviteId]);
    return true;
  },
});

// `inviteId` accepts from the in-app list, `tokenHash` from a link. Either way
// only the invited address can join.
export const acceptInvite = action({
  name: "acceptSpaceInvite",
  args: {
    userId: v.string(),
    email: v.string(),
    now: v.number(),
    tokenHash: v.optional(v.string()),
    inviteId: v.optional(v.string()),
  },
  handler: function* ({ userId, email, now, tokenHash, inviteId }) {
    const invite = tokenHash
      ? yield* getInviteByTokenHash({ tokenHash, now })
      : ((yield* selectFrom(spaceInvitesTable, "byId")
          .where((q) => q.eq("id", inviteId ?? ""))
          .first()) as SpaceInvite | undefined);
    if (
      !invite ||
      invite.expiresAt <= now ||
      (!tokenHash && invite.email !== email) ||
      (invite.acceptedBy && invite.acceptedBy !== userId)
    )
      throw new InviteNotFoundError();
    // The link holder already knows the address, so naming it leaks nothing.
    if (invite.email !== email)
      throw new SharingForbiddenError(
        `This invite was sent to ${invite.email}. Sign in with that address to join.`,
      );

    const joined = { inviteId: invite.id, spaceId: invite.spaceId };
    yield* upsert(spaceInvitesTable, [{ ...invite, acceptedBy: userId }]);
    const existing = yield* getSpaceMember({ spaceId: invite.spaceId, userId });
    // Joining again never changes an existing role.
    if (existing) return { ...joined, role: existing.role as SpaceRole };
    // Claimed earlier but no longer a member: they were removed since.
    if (invite.acceptedBy) throw new InviteNotFoundError();

    yield* insert(spaceMembersTable, [
      {
        id: memberId(invite.spaceId, userId),
        spaceId: invite.spaceId,
        userId,
        role: invite.role,
        createdAt: now,
      },
    ]);
    return { ...joined, role: invite.role as SpaceRole };
  },
});

export const consumeInvite = action({
  name: "consumeSpaceInvite",
  args: { inviteId: v.string() },
  handler: function* ({ inviteId }) {
    yield* deleteRows(spaceInvitesTable, [inviteId]);
  },
});

export const declineInvite = action({
  name: "declineSpaceInvite",
  args: { inviteId: v.string(), email: v.string() },
  handler: function* ({ inviteId, email }) {
    const invite = yield* selectFrom(spaceInvitesTable, "byId")
      .where((q) => q.eq("id", inviteId))
      .first();
    if (!invite || invite.email !== email) return false;
    yield* deleteRows(spaceInvitesTable, [inviteId]);
    return true;
  },
});

export const updateMemberRole = action({
  name: "updateSpaceMemberRole",
  args: {
    spaceId: v.string(),
    actorId: v.string(),
    userId: v.string(),
    role: inviteRole,
  },
  handler: function* ({ spaceId, actorId, userId, role }) {
    yield* requireManager(spaceId, actorId);
    const member = yield* requireMember(spaceId, userId);
    if (member.role === "owner")
      throw new SharingForbiddenError("The owner's role can't be changed");
    yield* upsert(spaceMembersTable, [{ ...member, role }]);
    return role as InviteRole;
  },
});

export const transferOwnership = action({
  name: "transferSpaceOwnership",
  args: { spaceId: v.string(), actorId: v.string(), userId: v.string() },
  handler: function* ({ spaceId, actorId, userId }) {
    const actor = yield* getSpaceMember({ spaceId, userId: actorId });
    if (actor?.role !== "owner")
      throw new SharingForbiddenError("Only the owner can transfer ownership");
    const member = yield* requireMember(spaceId, userId);
    if (member.userId === actorId) return;
    yield* upsert(spaceMembersTable, [
      { ...actor, role: "admin" },
      { ...member, role: "owner" },
    ]);
    const db = yield* getDbById({ id: spaceId, type: "space" });
    if (db) yield* upsert(dbsTable, [{ ...db, userId }]);
  },
});

// Removing yourself is leaving; the owner must transfer ownership or delete.
function* removableMember(spaceId: string, actorId: string, userId: string) {
  if (actorId !== userId) yield* requireManager(spaceId, actorId);
  const member = yield* requireMember(spaceId, userId);
  if (member.role === "owner")
    throw new SharingForbiddenError(
      "The owner can't leave; transfer ownership or delete the space",
    );
  return member;
}

// Checked before cleanup that must finish while the member still exists.
export const assertCanRemoveMember = selector({
  name: "assertCanRemoveSpaceMember",
  args: { spaceId: v.string(), actorId: v.string(), userId: v.string() },
  handler: function* ({ spaceId, actorId, userId }) {
    yield* removableMember(spaceId, actorId, userId);
  },
});

export const removeMember = action({
  name: "removeSpaceMember",
  args: { spaceId: v.string(), actorId: v.string(), userId: v.string() },
  handler: function* ({ spaceId, actorId, userId }) {
    const member = yield* removableMember(spaceId, actorId, userId);
    yield* deleteRows(spaceMembersTable, [member.id]);
  },
});

export const deleteSpaceSharing = action({
  name: "deleteSpaceSharing",
  args: { spaceId: v.string(), now: v.number() },
  handler: function* ({ spaceId, now }) {
    const db = yield* getDbById({ id: spaceId, type: "space" });
    if (db) yield* upsert(dbsTable, [{ ...db, deletedAt: now }]);
    const members = yield* listSpaceMembers({ spaceId });
    const invites = yield* listSpaceInvites({ spaceId });
    if (members.length)
      yield* deleteRows(
        spaceMembersTable,
        members.map((member) => member.id),
      );
    if (invites.length)
      yield* deleteRows(
        spaceInvitesTable,
        invites.map((invite) => invite.id),
      );
    if (yield* getPublicLink({ spaceId }))
      yield* deleteRows(spacePublicLinksTable, [spaceId]);
  },
});

export { spaceRole };
