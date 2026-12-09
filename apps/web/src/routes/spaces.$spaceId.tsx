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
import { readsSettled } from "@/store/storeDbs";
import { preloadRichTextEditor } from "@/components/RichText/loadRichTextEditor";
import { authUtils } from "@/lib/auth";
import { isDemoMode } from "@/lib/demoMode";
import {
  demoDbId,
  demoSpaceDBConfig,
  spaceDBConfig,
  userDBConfig,
} from "@/store/configs";
import { useFocusStore } from "@/store/focusSlice.ts";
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
    return {
      spaceDbPromise: loadSpaceDb(params.spaceId),
    };
  },
  loader: ({ context }) => {
    return context.spaceDbPromise;
  },
  pendingComponent: () => <LoadingScreen label="Loading space" />,
});

async function loadSpaceDb(spaceId: string) {
  if (isDemoMode()) return initDbStore(demoSpaceDBConfig());

  const userId = authUtils.getUserId();
  if (!userId || !authUtils.getToken()) {
    throw redirect({ to: "/login" });
  }

  authUtils.setLastUsedSpaceId(spaceId);
  await initDbStore(userDBConfig(userId));
  return initDbStore(spaceDBConfig(spaceId));
}

function RouteComponent() {
  const newStore = Route.useLoaderData();
  const { spaceId } = Route.useParams();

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
    <DBProvider value={newStore as SubscribableDB}>
      <ThemeProvider defaultTheme="dark" storageKey="vite-ui-theme">
        <InitialSyncGate showProgress>
          <KeyPressedCtxProvider>
            <div className="relative h-full">
              <div className="pointer-events-none absolute inset-x-0 top-0 z-0 h-10 [app-region:drag]" />

              <GlobalListener />
              <ResetFocusOnNavigate />
              <Backgrounds dbId={isDemoMode() ? demoDbId : spaceId} />

              <Outlet />
            </div>
          </KeyPressedCtxProvider>
        </InitialSyncGate>
      </ThemeProvider>
    </DBProvider>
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
