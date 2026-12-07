import { Outlet, createFileRoute } from "@tanstack/react-router";
import { ItemDetails } from "@/components/ItemDetails/ItemDetails.tsx";
import {
  detailsInsetStyle,
  useItemDetailsInset,
} from "@/components/ItemDetails/ItemDetailsStore.ts";
import { GlobalLayout } from "@/components/Layout/GlobalLayout.tsx";
import { LayoutWithSidebar } from "@/components/Layout/LayoutWithSidebar";
import { preloadSelectorAsync } from "@will-be-done/hyperdb";
import { projectsWithTaskStats } from "@will-be-done/slices/space";
import { startOfDay } from "date-fns";

export const Route = createFileRoute("/spaces/$spaceId/_withSidebar")({
  component: RouteComponent,
  loader: async ({ context }) => {
    const db = await context.spaceDbPromise;
    await preloadSelectorAsync(db, {
      selector: projectsWithTaskStats,
      args: { currentDate: startOfDay(new Date()).getTime() },
    });
  },
});

function RouteComponent() {
  const detailsInset = useItemDetailsInset();

  return (
    <GlobalLayout>
      <LayoutWithSidebar>
        {/* The details panel floats over the page, which runs on beneath it. */}
        <div
          className="relative flex h-full min-h-0"
          style={detailsInsetStyle(detailsInset)}
        >
          <div className="min-w-[300px] flex-1">
            <Outlet />
          </div>
          <div className="absolute inset-y-0 right-0 hidden sm:block">
            <ItemDetails />
          </div>
        </div>
      </LayoutWithSidebar>
    </GlobalLayout>
  );
}
