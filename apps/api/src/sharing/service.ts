import { randomBytes } from "node:crypto";
import { uuidv7 } from "uuidv7";
import { asyncDispatch, selectAsync, type DB } from "@will-be-done/hyperdb";
import {
  deleteSpace as deleteSpaceFromList,
  getSpaceById,
  putSharedSpace,
} from "@will-be-done/slices/user";
import { userDBConfig } from "../db/configs";
import { getHyperDB } from "../db/db";
import { hashEmailToken } from "../email/actions";
import type { AccountEmailService } from "../email/service";
import { renderSpaceInviteEmail } from "../email/templates";
import { getUserById, normalizeEmail } from "../slices/authSlice";
import { deleteDb } from "../slices/dbSlice";
import { deleteCalendarSourcesBySpace } from "../calendars/sources";
import { getSpaceRole } from "../services/databaseAccess";
import {
  acceptInvite as acceptInviteAction,
  canManage,
  createInvite,
  declineInvite as declineInviteAction,
  deleteSpaceSharing,
  getInviteByTokenHash,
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
import type { InviteRole, SpaceRole } from "./tables";

const userDb = async (userId: string) =>
  (await getHyperDB(userDBConfig(userId))).db;

// Members name a space in their own list; the owner's name is the one shown
// to people who have not joined yet.
async function ownerSpaceName(mainDB: DB, spaceId: string) {
  const members = await selectAsync(mainDB, {
    selector: listSpaceMembers,
    args: { spaceId },
  });
  const owner = members.find((member) => member.role === "owner");
  const space =
    owner &&
    (await selectAsync(await userDb(owner.userId), {
      selector: getSpaceById,
      args: { id: spaceId },
    }));
  return space?.name ?? "Shared space";
}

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
  const [members, invites] = await Promise.all([
    selectAsync(mainDB, { selector: listSpaceMembers, args: { spaceId } }),
    canManage(role)
      ? selectAsync(mainDB, { selector: listSpaceInvites, args: { spaceId } })
      : [],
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
    })),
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
  return Promise.all(
    invites.map(async (invite) => ({
      id: invite.id,
      role: invite.role,
      spaceName: await ownerSpaceName(mainDB, invite.spaceId),
      inviterEmail: inviterEmails.get(invite.invitedBy) ?? null,
    })),
  );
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
  const email = token
    ? undefined
    : await verifiedEmail(mainDB, accountEmail, userId);
  const { spaceId, role } = await asyncDispatch(
    mainDB,
    acceptInviteAction({
      userId,
      now: Date.now(),
      ...(token ? { tokenHash: hashEmailToken(token) } : {}),
      ...(inviteId ? { inviteId } : {}),
      ...(email ? { email } : {}),
    }),
  );
  const name = await putSpaceInList(mainDB, userId, spaceId, role);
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
  await putSpaceInList(mainDB, args.userId, args.spaceId, role);
}

export async function transferOwnership(
  mainDB: DB,
  args: { spaceId: string; actorId: string; userId: string },
) {
  await asyncDispatch(mainDB, transferOwnershipAction(args));
  await putSpaceInList(mainDB, args.userId, args.spaceId, "owner");
  await putSpaceInList(mainDB, args.actorId, args.spaceId, "admin");
}

export async function removeMember(
  mainDB: DB,
  args: { spaceId: string; actorId: string; userId: string },
) {
  await asyncDispatch(mainDB, removeMemberAction(args));
  await asyncDispatch(
    await userDb(args.userId),
    deleteSpaceFromList({ id: args.spaceId }),
  );
}

export async function deleteSharedSpace(
  mainDB: DB,
  { spaceId, actorId }: { spaceId: string; actorId: string },
) {
  const role = await getSpaceRole(spaceId, actorId, mainDB);
  if (role !== "owner")
    throw new SharingForbiddenError("Only the owner can delete a space");
  const memberIds = await asyncDispatch(
    mainDB,
    deleteSpaceSharing({ spaceId }),
  );
  await asyncDispatch(mainDB, deleteDb({ id: spaceId, type: "space" }));
  await asyncDispatch(mainDB, deleteCalendarSourcesBySpace({ spaceId }));
  for (const userId of memberIds) {
    await asyncDispatch(
      await userDb(userId),
      deleteSpaceFromList({ id: spaceId }),
    );
  }
}

// Owners delete the space for everyone; anyone else leaves it.
export async function deleteOrLeaveSpace(
  mainDB: DB,
  { spaceId, userId }: { spaceId: string; userId: string },
) {
  const role = await getSpaceRole(spaceId, userId, mainDB);
  if (role === "owner")
    await deleteSharedSpace(mainDB, { spaceId, actorId: userId });
  else await removeMember(mainDB, { spaceId, actorId: userId, userId });
}
