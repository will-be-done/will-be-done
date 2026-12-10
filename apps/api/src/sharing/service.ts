import { randomBytes } from "node:crypto";
import { uuidv7 } from "uuidv7";
import { asyncDispatch, selectAsync, type DB } from "@will-be-done/hyperdb";
import { Effect } from "effect";
import {
  deleteSpace as deleteSpaceFromList,
  getSpacesByIds,
  canManage,
  canWrite,
  putSharedSpace,
  updateSpace,
} from "@will-be-done/slices/user";
import { userDBConfig } from "../db/configs";
import { getHyperDB } from "../db/db";
import { hashEmailToken } from "../email/actions";
import type { AccountEmailService } from "../email/service";
import { renderSpaceInviteEmail } from "../email/templates";
import { getUserById, normalizeEmail } from "../slices/authSlice";
import { removeCalendarSource } from "../calendars/service";
import {
  calendarSourcesBySpace,
  deleteCalendarSourcesBySpace,
} from "../calendars/sources";
import { MainDatabase } from "../db/mainDatabase";
import { getSpaceRole } from "../services/databaseAccess";
import {
  acceptInvite as acceptInviteAction,
  assertCanRemoveMember,
  consumeInvite,
  createInvite,
  declineInvite as declineInviteAction,
  deleteSpaceSharing,
  disablePublicLink as disablePublicLinkAction,
  enablePublicLink as enablePublicLinkAction,
  getInviteByTokenHash,
  getPublicLink,
  InviteNotFoundError,
  getSpaceOwners,
  getUsersByIds,
  listInvitesForEmail,
  listSpaceInvites,
  listSpaceMembers,
  removeMember as removeMemberAction,
  revokeInvite as revokeInviteAction,
  SharingForbiddenError,
  transferOwnership as transferOwnershipAction,
  updateMemberRole,
} from "./actions";
import { authenticateGuest } from "./guests";
import type { InviteRole, SpaceRole } from "./tables";

const userDb = async (userId: string) =>
  (await getHyperDB(userDBConfig(userId))).db;

// Members name a space in their own list; the owner's name is the one shown
// to people who have not joined yet.
async function ownerSpaceNames(mainDB: DB, spaceIds: string[]) {
  const owners = await selectAsync(mainDB, {
    selector: getSpaceOwners,
    args: { spaceIds: [...new Set(spaceIds)] },
  });
  const spacesByOwner = new Map<string, string[]>();
  for (const { userId, spaceId } of owners)
    spacesByOwner.set(userId, [...(spacesByOwner.get(userId) ?? []), spaceId]);
  const names = new Map<string, string>();
  for (const [ownerId, ids] of spacesByOwner) {
    const spaces = await selectAsync(await userDb(ownerId), {
      selector: getSpacesByIds,
      args: { ids },
    });
    for (const space of spaces) names.set(space.id, space.name);
  }
  return (spaceId: string) => names.get(spaceId) ?? "Shared space";
}

const ownerSpaceName = async (mainDB: DB, spaceId: string) =>
  (await ownerSpaceNames(mainDB, [spaceId]))(spaceId);

async function putSpaceInList(
  mainDB: DB,
  userId: string,
  spaceId: string,
  role: SpaceRole,
) {
  const space = await asyncDispatch(
    await userDb(userId),
    putSharedSpace({
      id: spaceId,
      name: await ownerSpaceName(mainDB, spaceId),
      role,
    }),
  );
  return space.name;
}

async function requireUser(mainDB: DB, userId: string) {
  const user = await selectAsync(mainDB, {
    selector: getUserById,
    args: { id: userId },
  });
  if (!user) throw new SharingForbiddenError("Unknown user");
  return user;
}

export async function listMembers(
  mainDB: DB,
  { spaceId, userId }: { spaceId: string; userId: string },
) {
  const role = await getSpaceRole(spaceId, userId, mainDB);
  const manager = canManage(role);
  const [members, invites, publicLink] = await Promise.all([
    selectAsync(mainDB, { selector: listSpaceMembers, args: { spaceId } }),
    manager
      ? selectAsync(mainDB, { selector: listSpaceInvites, args: { spaceId } })
      : [],
    manager
      ? selectAsync(mainDB, { selector: getPublicLink, args: { spaceId } })
      : undefined,
  ]);
  const users = await selectAsync(mainDB, {
    selector: getUsersByIds,
    args: { ids: members.map((member) => member.userId) },
  });
  const emails = new Map(users.map((user) => [user.id, user.email]));
  return {
    role,
    members: members.map((member) => ({
      userId: member.userId,
      email: emails.get(member.userId) ?? "",
      role: member.role,
      joinedAt: member.createdAt,
    })),
    invites: invites.map((invite) => ({
      id: invite.id,
      email: invite.email,
      role: invite.role,
      expiresAt: invite.expiresAt,
      token: invite.token ?? null,
    })),
    publicLinkToken: publicLink?.token ?? null,
  };
}

export async function enablePublicLink(
  mainDB: DB,
  { spaceId, actorId }: { spaceId: string; actorId: string },
) {
  // Registers the owner of a space from before sharing.
  await getSpaceRole(spaceId, actorId, mainDB);
  const token = randomBytes(32).toString("base64url");
  await asyncDispatch(
    mainDB,
    enablePublicLinkAction({
      spaceId,
      actorId,
      token,
      tokenHash: hashEmailToken(token),
      now: Date.now(),
    }),
  );
  return { token };
}

export async function disablePublicLink(
  mainDB: DB,
  args: { spaceId: string; actorId: string },
) {
  await getSpaceRole(args.spaceId, args.actorId, mainDB);
  await asyncDispatch(mainDB, disablePublicLinkAction(args));
}

export async function previewPublicLink(mainDB: DB, token: string) {
  const guest = await authenticateGuest(token, mainDB);
  if (!guest) return null;
  return {
    spaceId: guest.spaceId,
    spaceName: await ownerSpaceName(mainDB, guest.spaceId),
  };
}

export async function inviteMember(
  mainDB: DB,
  accountEmail: AccountEmailService | undefined,
  {
    spaceId,
    actorId,
    email,
    role,
  }: { spaceId: string; actorId: string; email: string; role: InviteRole },
) {
  const token = randomBytes(32).toString("base64url");
  const templateConfig = accountEmail?.enabled
    ? accountEmail.templateConfig
    : undefined;
  const to = normalizeEmail(email);
  const emailPayload = templateConfig
    ? renderSpaceInviteEmail(templateConfig, to, {
        inviterEmail: (await requireUser(mainDB, actorId)).email,
        spaceName: await ownerSpaceName(mainDB, spaceId),
        role,
        token,
      })
    : undefined;
  const invite = await asyncDispatch(
    mainDB,
    createInvite({
      id: uuidv7(),
      spaceId,
      actorId,
      email: to,
      role,
      token,
      tokenHash: hashEmailToken(token),
      now: Date.now(),
      ...(emailPayload ? { emailPayload } : {}),
    }),
  );
  return { inviteId: invite.id, token, emailSent: Boolean(emailPayload) };
}

export async function revokeInvite(
  mainDB: DB,
  args: { spaceId: string; actorId: string; inviteId: string },
) {
  return asyncDispatch(mainDB, revokeInviteAction(args));
}

export async function previewInvite(mainDB: DB, token: string) {
  const invite = await selectAsync(mainDB, {
    selector: getInviteByTokenHash,
    args: { tokenHash: hashEmailToken(token), now: Date.now() },
  });
  if (!invite) return null;
  const inviter = await selectAsync(mainDB, {
    selector: getUserById,
    args: { id: invite.invitedBy },
  });
  return {
    spaceName: await ownerSpaceName(mainDB, invite.spaceId),
    inviterEmail: inviter?.email ?? null,
    email: invite.email,
    role: invite.role,
  };
}

// Without email delivery an address can't be verified, so invites to it are
// offered to whoever registered it.
async function verifiedEmail(
  mainDB: DB,
  accountEmail: AccountEmailService | undefined,
  userId: string,
) {
  const user = await requireUser(mainDB, userId);
  return accountEmail?.enabled && !user.emailVerifiedAt
    ? null
    : normalizeEmail(user.email);
}

export async function listMyInvites(
  mainDB: DB,
  accountEmail: AccountEmailService | undefined,
  userId: string,
) {
  const email = await verifiedEmail(mainDB, accountEmail, userId);
  if (!email) return [];
  const invites = await selectAsync(mainDB, {
    selector: listInvitesForEmail,
    args: { email, now: Date.now() },
  });
  const inviters = await selectAsync(mainDB, {
    selector: getUsersByIds,
    args: { ids: [...new Set(invites.map((invite) => invite.invitedBy))] },
  });
  const inviterEmails = new Map(inviters.map((user) => [user.id, user.email]));
  const spaceName = await ownerSpaceNames(
    mainDB,
    invites.map((invite) => invite.spaceId),
  );
  return invites.map((invite) => ({
    id: invite.id,
    role: invite.role,
    spaceName: spaceName(invite.spaceId),
    inviterEmail: inviterEmails.get(invite.invitedBy) ?? null,
  }));
}

export async function acceptInvite(
  mainDB: DB,
  accountEmail: AccountEmailService | undefined,
  {
    userId,
    token,
    inviteId,
  }: { userId: string; token?: string; inviteId?: string },
) {
  // Opening an emailed link shows access to the inbox, so it needs no
  // verified address; the in-app list does.
  const email = token
    ? normalizeEmail((await requireUser(mainDB, userId)).email)
    : await verifiedEmail(mainDB, accountEmail, userId);
  if (!email) throw new InviteNotFoundError();
  const {
    inviteId: acceptedId,
    spaceId,
    role,
  } = await asyncDispatch(
    mainDB,
    acceptInviteAction({
      userId,
      email,
      now: Date.now(),
      ...(token ? { tokenHash: hashEmailToken(token) } : {}),
      ...(inviteId ? { inviteId } : {}),
    }),
  );
  const name = await putSpaceInList(mainDB, userId, spaceId, role);
  await asyncDispatch(mainDB, consumeInvite({ inviteId: acceptedId }));
  return { spaceId, role, name };
}

export async function declineInvite(
  mainDB: DB,
  accountEmail: AccountEmailService | undefined,
  { userId, inviteId }: { userId: string; inviteId: string },
) {
  const email = await verifiedEmail(mainDB, accountEmail, userId);
  if (!email) return false;
  return asyncDispatch(mainDB, declineInviteAction({ inviteId, email }));
}

export async function changeMemberRole(
  mainDB: DB,
  args: { spaceId: string; actorId: string; userId: string; role: InviteRole },
) {
  const role = await asyncDispatch(mainDB, updateMemberRole(args));
  // A viewer can't write, and their calendars would keep mirroring events
  // into the space. Setting the role again retries a failed cleanup.
  if (!canWrite(role))
    await removeMemberCalendars(mainDB, args.spaceId, args.userId);
  await putSpaceInList(mainDB, args.userId, args.spaceId, role);
}

export async function transferOwnership(
  mainDB: DB,
  args: { spaceId: string; actorId: string; userId: string },
) {
  if (args.actorId === args.userId) return;
  await asyncDispatch(mainDB, transferOwnershipAction(args));
  await putSpaceInList(mainDB, args.userId, args.spaceId, "owner");
  await putSpaceInList(mainDB, args.actorId, args.spaceId, "admin");
}

// Each member lists the space under its own row, so a rename is copied to
// all of them.
export async function renameSpace(
  mainDB: DB,
  { spaceId, userId, name }: { spaceId: string; userId: string; name: string },
) {
  const role = await getSpaceRole(spaceId, userId, mainDB);
  if (!canManage(role))
    throw new SharingForbiddenError(
      "Only owners and admins can rename a space",
    );
  const members = await selectAsync(mainDB, {
    selector: listSpaceMembers,
    args: { spaceId },
  });
  for (const member of members) {
    if (member.userId !== userId)
      await asyncDispatch(
        await userDb(member.userId),
        updateSpace({ id: spaceId, name }),
      );
  }
  return asyncDispatch(
    await userDb(userId),
    updateSpace({ id: spaceId, name }),
  );
}

// Their calendars mirror personal events into the space, so they go too.
async function removeMemberCalendars(
  mainDB: DB,
  spaceId: string,
  userId: string,
) {
  const sources = await selectAsync(mainDB, {
    selector: calendarSourcesBySpace,
    args: { spaceId },
  });
  for (const source of sources) {
    if (source.userId !== userId) continue;
    await Effect.runPromise(
      removeCalendarSource(source).pipe(
        Effect.provideService(MainDatabase, mainDB),
      ),
    );
  }
}

const removeFromList = async (userId: string, spaceId: string) =>
  asyncDispatch(await userDb(userId), deleteSpaceFromList({ id: spaceId }));

export async function removeMember(
  mainDB: DB,
  args: { spaceId: string; actorId: string; userId: string },
) {
  // Calendars go first so that a failed cleanup is retried while the member
  // still exists to be removed.
  await selectAsync(mainDB, { selector: assertCanRemoveMember, args });
  await removeMemberCalendars(mainDB, args.spaceId, args.userId);
  await asyncDispatch(mainDB, removeMemberAction(args));
  await removeFromList(args.userId, args.spaceId);
}

// The dbs row stays as a tombstone, so a device that still lists the space
// can't register it again. Membership goes last, and the owner's own list
// row after it, so the owner can retry a delete that failed partway.
export async function deleteSharedSpace(
  mainDB: DB,
  { spaceId, actorId }: { spaceId: string; actorId: string },
) {
  const role = await getSpaceRole(spaceId, actorId, mainDB);
  if (role !== "owner")
    throw new SharingForbiddenError("Only the owner can delete a space");
  const members = await selectAsync(mainDB, {
    selector: listSpaceMembers,
    args: { spaceId },
  });
  for (const member of members) {
    if (member.userId !== actorId) await removeFromList(member.userId, spaceId);
  }
  await asyncDispatch(mainDB, deleteCalendarSourcesBySpace({ spaceId }));
  await asyncDispatch(mainDB, deleteSpaceSharing({ spaceId, now: Date.now() }));
  await removeFromList(actorId, spaceId);
}

// Owners delete the space for everyone; anyone else leaves it.
export async function deleteOrLeaveSpace(
  mainDB: DB,
  {
    spaceId,
    userId,
    action,
  }: {
    spaceId: string;
    userId: string;
    // What the user confirmed; their role may have changed since.
    action: "delete" | "leave";
  },
) {
  const role = await getSpaceRole(spaceId, userId, mainDB);
  const owner = role === "owner";
  if (action !== (owner ? "delete" : "leave"))
    throw new SharingForbiddenError(
      "Your role in this space changed. Reload and try again.",
    );
  if (owner) await deleteSharedSpace(mainDB, { spaceId, actorId: userId });
  else await removeMember(mainDB, { spaceId, actorId: userId, userId });
}
