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
import { type SubscribableDB } from "@will-be-done/hyperdb";
import { DBProvider } from "@will-be-done/hyperdb/react";
import { initDbStore } from "@/store/load.ts";
import { authUtils } from "@/lib/auth";
import { isDemoMode } from "@/lib/demoMode";
import {
  demoSpaceDBConfig,
  demoUserDBConfig,
  spaceDBConfig,
  userDBConfig,
} from "@/store/configs";
import { useFocusStore } from "@/store/focusSlice.ts";
import { useEffect } from "react";
import { captureWebAnalytics } from "@/lib/analytics";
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
    const userDbPromise = loadUserDb(params.spaceId);
    return {
      userDbPromise,
      spaceDbPromise: userDbPromise.then(() => loadSpaceDb(params.spaceId)),
    };
  },
  loader: async ({ context }) => {
    const [spaceDb, userDb] = await Promise.all([
      context.spaceDbPromise,
      context.userDbPromise,
    ]);
    return { spaceDb, userDb };
  },
  pendingComponent: () => <LoadingScreen label="Loading space" />,
});

function loadUserDb(spaceId: string) {
  if (isDemoMode()) return initDbStore(demoUserDBConfig());

  const userId = authUtils.getUserId();
  if (!userId || !authUtils.getToken()) {
    throw redirect({ to: "/login" });
  }

  authUtils.setLastUsedSpaceId(spaceId);
  return initDbStore(userDBConfig(userId));
}

function loadSpaceDb(spaceId: string) {
  return initDbStore(
    isDemoMode() ? demoSpaceDBConfig() : spaceDBConfig(spaceId),
  );
}

function RouteComponent() {
  const { spaceDb, userDb } = Route.useLoaderData();
  const { spaceId } = Route.useParams();

  useEffect(() => {
    if (isDemoMode()) return;
    captureWebAnalytics({
      name: "space_opened",
      properties: { space_id: spaceId },
    });
  }, [spaceId]);

  return (
    <DBProvider value={spaceDb as SubscribableDB}>
      <ThemeProvider userDb={userDb as SubscribableDB}>
        <InitialSyncGate showProgress>
          <KeyPressedCtxProvider>
            <div className="relative h-full">
              <div className="pointer-events-none absolute inset-x-0 top-0 z-0 h-10 [app-region:drag]" />

              <GlobalListener />
              <ResetFocusOnNavigate />

              <Outlet />
            </div>
          </KeyPressedCtxProvider>
        </InitialSyncGate>
      </ThemeProvider>
    </DBProvider>
  );
}

function ResetFocusOnNavigate() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  useEffect(() => {
    useFocusStore.getState().resetFocus();
  }, [pathname]);

  return null;
}
