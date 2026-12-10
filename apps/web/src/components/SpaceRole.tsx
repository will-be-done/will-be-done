import { useEffect, type ReactNode } from "react";
import { type SubscribableDB } from "@will-be-done/hyperdb";
import { DBProvider, useAsyncSelector } from "@will-be-done/hyperdb/react";
import {
  canWrite,
  getSpaceById,
  spaceRoleOf,
  type SpaceRole,
} from "@will-be-done/slices/user";
import { toast } from "sonner";
import { onReadOnlyWriteBlocked, setSpaceReadOnly } from "@/store/spaceAccess";
import { SpaceRoleContext } from "./spaceRoleContext";

function RoleReader({
  spaceId,
  initialRole,
  children,
}: {
  spaceId: string;
  initialRole: SpaceRole;
  children: ReactNode;
}) {
  const { data: space } = useAsyncSelector({
    selector: getSpaceById,
    args: { id: spaceId },
  });
  // Until sync brings a just-joined space down, keep the role it opened with.
  const role = space ? spaceRoleOf(space) : initialRole;

  useEffect(() => {
    setSpaceReadOnly(spaceId, !canWrite(role));
  }, [spaceId, role]);

  return <SpaceRoleContext value={role}>{children}</SpaceRoleContext>;
}

// Roles live in the user's own database, which the server updates when an
// admin changes them.
export function SpaceRoleProvider({
  userDb,
  spaceId,
  initialRole,
  children,
}: {
  userDb: SubscribableDB | null;
  spaceId: string;
  initialRole: SpaceRole;
  children: ReactNode;
}) {
  useEffect(
    () =>
      onReadOnlyWriteBlocked((error) =>
        toast.error(error.message, { id: "read-only-space" }),
      ),
    [],
  );
  if (!userDb)
    return <SpaceRoleContext value={initialRole}>{children}</SpaceRoleContext>;
  return (
    <DBProvider value={userDb}>
      <RoleReader spaceId={spaceId} initialRole={initialRole}>
        {children}
      </RoleReader>
    </DBProvider>
  );
}
