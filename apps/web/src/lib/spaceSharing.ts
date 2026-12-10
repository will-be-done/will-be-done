import { asyncDispatch, type SubscribableDB } from "@will-be-done/hyperdb";
import {
  deleteSpace,
  putSharedSpace,
  updateSpace,
  type SpaceRole,
} from "@will-be-done/slices/user";
import { redirect } from "@tanstack/react-router";
import { initDbStore } from "@/store/load";
import { userDBConfig } from "@/store/configs";
import { authUtils } from "./auth";
import { getPendingInviteToken } from "./pendingInvite";

export const roleLabels: Record<SpaceRole, string> = {
  owner: "Owner",
  admin: "Admin",
  editor: "Editor",
  viewer: "Viewer",
};

export const roleDescriptions: Record<Exclude<SpaceRole, "owner">, string> = {
  admin: "Edits everything and manages members",
  editor: "Edits everything",
  viewer: "Sees everything, changes nothing",
};

const userDB = async () => {
  const userId = authUtils.getUserId();
  if (!userId) throw redirect({ to: "/login" });
  return (await initDbStore(userDBConfig(userId))) as SubscribableDB;
};

// The server adds the space to the member's list and sync brings it down;
// adding it here too lets the space open before that sync finishes.
export async function showJoinedSpace(space: {
  spaceId: string;
  name: string;
  role: SpaceRole;
}) {
  await asyncDispatch(
    (await userDB()).withTraits({ type: "skip-sync" }),
    putSharedSpace({ id: space.spaceId, name: space.name, role: space.role }),
  );
  authUtils.setSpaceNames([{ spaceId: space.spaceId, name: space.name }]);
}

// The server renames every member's row; this shows it before sync does.
export async function showRenamedSpace(spaceId: string, name: string) {
  await asyncDispatch(
    (await userDB()).withTraits({ type: "skip-sync" }),
    updateSpace({ id: spaceId, name }),
  );
  authUtils.setSpaceNames([{ spaceId, name }]);
}

export async function hideSpace(spaceId: string) {
  await asyncDispatch(await userDB(), deleteSpace({ id: spaceId }));
}

// An invite opened while signed out waits until the user is signed in.
export function redirectToPendingInvite() {
  if (getPendingInviteToken()) throw redirect({ to: "/invite" });
}
