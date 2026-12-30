import { GlobalListener } from "@/components/GlobalListener/GlobalListener.tsx";
import { ThemeProvider } from "@/components/ui/theme-provider";
import { KeyPressedCtxProvider } from "@/components/GlobalListener/KeyPressedCtxProvider.tsx";
import {
  Outlet,
  redirect,
  createFileRoute,
  useRouterState,
} from "@tanstack/react-router";
import { zodValidator } from "@tanstack/zod-adapter";
import { z } from "zod";
import { selectAsync, type SubscribableDB } from "@will-be-done/hyperdb";
import {
  canWrite,
  getSpaceById,
  type SpaceRole,
} from "@will-be-done/slices/user";
import { listedSpaceRole, setSpaceReadOnly } from "@/store/spaceAccess";
import { SpaceRoleProvider } from "@/components/SpaceRole";
import { DBProvider } from "@will-be-done/hyperdb/react";
import { initDbStore } from "@/store/load.ts";
import { readsSettled } from "@/store/storeDbs";
import { preloadRichTextEditor } from "@/components/RichText/loadRichTextEditor";
import { authUtils } from "@/lib/auth";
import { isDemoMode } from "@/lib/demoMode";
import { redirectToPendingInvite } from "@/lib/spaceSharing";
import { guestTokenOf } from "@/lib/guestAccess";
import {
  demoDbId,
  demoSpaceDBConfig,
  spaceDBConfig,
  userDBConfig,
} from "@/store/configs";
import { useFocusStore } from "@/store/focusSlice.ts";
import { SpaceShellBridge } from "@/components/MobileShell/SpaceShellBridge";
import { useEffect } from "react";
import { captureWebAnalytics } from "@/lib/analytics";
import {
  useDefaultBackgrounds,
  usePresetBackgroundsOffline,
} from "@/components/Background/useDefaultBackgrounds";
import {
  InitialSyncGate,
  LoadingScreen,
} from "@/components/Layout/LoadingScreen";

// Every view under a space can show an item in a popup over itself.
const searchParams = z.object({
  peek: z.string().optional(),
});

export const Route = createFileRoute("/spaces/$spaceId")({
  component: RouteComponent,
  validateSearch: zodValidator(searchParams),
  beforeLoad: ({ params }) => {
    if (!isDemoMode()) redirectToPendingInvite();
    const spacePromise = loadSpaceDb(params.spaceId);
    return {
      spacePromise,
      spaceDbPromise: spacePromise.then(({ spaceDb }) => spaceDb),
    };
  },
  loader: ({ context }) => {
    return context.spacePromise;
  },
  pendingComponent: () => <LoadingScreen label="Loading space" />,
});

async function loadSpaceDb(spaceId: string) {
  if (isDemoMode())
    return {
      spaceDb: await initDbStore(demoSpaceDBConfig()),
      userDb: null,
      role: "owner" as SpaceRole,
      guest: false,
    };

  const userId = authUtils.getToken() ? authUtils.getUserId() : null;
  const shareToken = guestTokenOf(spaceId);
  if (!userId && !shareToken) throw redirect({ to: "/login" });

  const userDb = userId
    ? ((await initDbStore(userDBConfig(userId))) as SubscribableDB)
    : null;
  const space =
    userDb &&
    (await selectAsync(userDb, {
      selector: getSpaceById,
      args: { id: spaceId },
    }));
  // Members open their own copy; anyone else with the link is a guest.
  if (shareToken && !space) {
    setSpaceReadOnly(spaceId, true);
    return {
      spaceDb: await initDbStore(
        spaceDBConfig(spaceId, { kind: "guest", shareToken }),
      ),
      userDb: null,
      role: "viewer" as SpaceRole,
      guest: true,
    };
  }
  if (!userId || !userDb) throw redirect({ to: "/login" });

  authUtils.setLastUsedSpaceId(spaceId);
  const role = listedSpaceRole(space ?? undefined);
  // Known before the space opens, so its startup writes respect it.
  setSpaceReadOnly(spaceId, !canWrite(role));
  return {
    spaceDb: await initDbStore(
      spaceDBConfig(spaceId, { kind: "member", userId }),
    ),
    userDb,
    role,
    guest: false,
  };
}

function RouteComponent() {
  const { spaceDb: newStore, userDb, role, guest } = Route.useLoaderData();
  const { spaceId } = Route.useParams();

  // Shared pages stay out of search results even if a link is posted.
  useEffect(() => {
    if (!guest) return;
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex";
    document.head.append(meta);
    return () => meta.remove();
  }, [guest]);

  useEffect(() => {
    void readsSettled(newStore as SubscribableDB).then(preloadRichTextEditor);
  }, [newStore]);

  useEffect(() => {
    if (isDemoMode()) return;
    captureWebAnalytics({
      name: "space_opened",
      properties: { space_id: spaceId },
    });
  }, [spaceId]);

  return (
    <SpaceRoleProvider userDb={userDb} spaceId={spaceId} initialRole={role}>
      <DBProvider value={newStore as SubscribableDB}>
        <ThemeProvider defaultTheme="dark" storageKey="vite-ui-theme">
          <InitialSyncGate showProgress>
            <KeyPressedCtxProvider>
              <div className="relative h-full">
                <div className="pointer-events-none absolute inset-x-0 top-0 z-0 h-10 [app-region:drag]" />

                <GlobalListener />
                <ResetFocusOnNavigate />
                <Backgrounds dbId={isDemoMode() ? demoDbId : spaceId} />
                {!guest && !isDemoMode() && (
                  <SpaceShellBridge spaceId={spaceId} />
                )}

                <Outlet />
              </div>
            </KeyPressedCtxProvider>
          </InitialSyncGate>
        </ThemeProvider>
      </DBProvider>
    </SpaceRoleProvider>
  );
}

function Backgrounds({ dbId }: { dbId: string }) {
  useDefaultBackgrounds(dbId);
  usePresetBackgroundsOffline();
  return null;
}

function ResetFocusOnNavigate() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  useEffect(() => {
    useFocusStore.getState().resetFocus();
  }, [pathname]);

  return null;
}
