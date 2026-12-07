import { useSidebarStore } from "@/store/sidebarStore.ts";
import { AppSidebar } from "@/components/Sidebar/AppSidebar.tsx";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar.tsx";
import { SpaceNavLinks } from "@/components/SpaceNavLinks.tsx";
import { Route } from "@/routes/spaces.$spaceId.tsx";
import { cn } from "@/lib/utils.ts";

const triggerClass =
  "size-8 cursor-pointer rounded-lg bg-panel-tinted text-content-tinted ring-1 ring-ring hover:text-primary";

// The view tabs and the sidebar's toggle stay at the window's corner, where
// the other views keep the tabs, whether the sidebar is open or not. Phones
// switch views from the sidebar instead.
const FloatingViewTabs = () => {
  const spaceId = Route.useParams().spaceId;
  const { isMobile } = useSidebar();

  return (
    <div className="absolute left-2 top-0 z-40 hidden items-start gap-1 sm:flex desktop-macos:flex [app-region:no-drag]">
      <SpaceNavLinks spaceId={spaceId} withSearch />
      {/* On a phone, PhoneSidebarTrigger opens the sidebar instead. */}
      <SidebarTrigger
        className={cn(
          "mt-2",
          triggerClass,
          isMobile && "hidden desktop-macos:inline-flex",
        )}
      />
    </div>
  );
};

const PhoneSidebarTrigger = () => {
  const { isMobile } = useSidebar();
  if (!isMobile) return null;

  return (
    <SidebarTrigger
      className={cn(
        triggerClass,
        "absolute left-2 top-2 z-30 after:absolute after:-inset-1.5 backdrop-blur-md safari:backdrop-blur-none desktop-macos:hidden [app-region:no-drag]",
      )}
    />
  );
};

const MIN_SIDEBAR_WIDTH = 272;

export const LayoutWithSidebar = ({
  children,
}: {
  children: React.ReactNode;
}) => {
  const storedWidth = useSidebarStore((s) => s.width);
  const sidebarWidth = Math.max(storedWidth, MIN_SIDEBAR_WIDTH);
  const setSidebarWidth = useSidebarStore((s) => s.setWidth);

  return (
    <SidebarProvider
      defaultOpen={true}
      className={cn(
        "relative min-h-0 h-full w-full",
        // --tabs-inset: how far the view tabs reach down into the page while
        // the sidebar is closed, for pages without a header beside them.
        "sm:has-[[data-collapsible=offcanvas]]:[--tabs-inset:2.5rem] desktop-macos:max-sm:[--tabs-inset:2.5rem]",
      )}
      width={sidebarWidth}
      onWidthChange={setSidebarWidth}
    >
      <AppSidebar />
      <FloatingViewTabs />
      <SidebarInset className="min-h-0 bg-transparent">
        <div className="relative h-full">
          <PhoneSidebarTrigger />
          {children}
          {/* {!isDemoMode() && ( */}
          {/*   <div className="absolute right-0 top-0"> */}
          {/*     <div className="flex items-center rounded-bl-lg text-[13px] bg-surface-elevated/70 backdrop-blur-md ring-1 ring-ring text-content-tinted h-8 px-3 gap-4"> */}
          {/*       <Link */}
          {/*         className="transition-colors hover:text-primary" */}
          {/*         to="/spaces" */}
          {/*       > */}
          {/*         spaces */}
          {/*       </Link> */}
          {/*     </div> */}
          {/*   </div> */}
          {/* )} */}
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
};
