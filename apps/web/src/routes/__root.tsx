import { lazy, Suspense } from "react";
import {
  HeadContent,
  Outlet,
  createRootRoute,
  useRouterState,
} from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { TRPCProvider, trpcClient } from "@/lib/trpc";
import { queryClient } from "@/lib/query";
import { PromptDialogHost } from "@/components/ui/prompt-dialog";
import { useDevtoolsEnabled } from "@/lib/devtools";
import { Toaster } from "@/components/ui/sonner";
import { EmailVerificationReminder } from "@/components/Auth/EmailVerificationReminder";
import { PwaUpdateController } from "@/components/PwaUpdateController";
import { ShellUpdateController } from "@/components/MobileShell/ShellUpdateController";

const HyperDBDevtools = lazy(() =>
  import("@will-be-done/hyperdb-devtool/react").then(({ HyperDBDevtools }) => ({
    default: HyperDBDevtools,
  })),
);

export const Route = createRootRoute({
  component: RouteComponent,
});

function RouteComponent() {
  const isPopup = useRouterState({
    select: (state) => state.location.pathname === "/popup",
  });

  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <HeadContent />
        {isPopup ? <PopupRoot /> : <ApplicationRoot />}
      </TRPCProvider>
    </QueryClientProvider>
  );
}

function PopupRoot() {
  return <Outlet />;
}

function ApplicationRoot() {
  const devtoolsEnabled = useDevtoolsEnabled();

  return (
    <>
      <Outlet />
      <EmailVerificationReminder />
      {window.mobileShell ? <ShellUpdateController /> : <PwaUpdateController />}
      <Toaster />
      <PromptDialogHost />
      {devtoolsEnabled && (
        <Suspense fallback={null}>
          <HyperDBDevtools
            position="bottom"
            buttonPosition="bottom-right"
            maxTraces={1000}
          />
        </Suspense>
      )}

      {/* <TanStackRouterDevtools position="bottom-right" /> */}
    </>
  );
}
