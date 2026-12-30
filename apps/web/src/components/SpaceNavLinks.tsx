import { Link, useRouterState } from "@tanstack/react-router";
import { HoverCard } from "radix-ui";
import { Search } from "lucide-react";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import { mindmapsWithTitlesByIds } from "@will-be-done/slices/space";
import { cn } from "@/lib/utils.ts";
import {
  RECENT_MINDMAPS_LIMIT,
  useRecentMindmaps,
} from "@/components/Mindmap/recentMindmaps.ts";
import { mindmapTitle } from "@/components/Mindmap/useCreateMindmap.ts";
import { openSearch } from "@/components/Search/searchStore.ts";
import { DesktopHistoryButtons } from "@/components/Layout/DesktopHistoryButtons.tsx";

const linkClass = (isActive: boolean) =>
  cn(
    "px-2 py-1 rounded text-[12px] font-medium transition-colors",
    isActive
      ? "text-accent bg-accent/10"
      : "text-content-tinted/55 hover:text-content/80 hover:bg-white/[0.05]",
  );

const noIds: string[] = [];

// Mounted only while the card is open, so other pages don't read mindmaps.
const RecentMindmapsCard = ({ spaceId }: { spaceId: string }) => {
  const recentIds = useRecentMindmaps((s) => s.idsBySpace[spaceId]);
  const { data: mindmaps = [] } = useAsyncSelector({
    selector: mindmapsWithTitlesByIds,
    args: { ids: recentIds ?? noIds },
  });
  const recent = mindmaps.slice(0, RECENT_MINDMAPS_LIMIT);
  if (recent.length === 0) return null;

  return (
    <HoverCard.Content
      align="start"
      sideOffset={6}
      className="bg-popover text-content z-50 w-56 rounded-xl p-1.5 shadow-[0_16px_48px_rgba(0,0,0,0.6)] ring-1 ring-dialog-border data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[side=bottom]:slide-in-from-top-2"
    >
      <div className="px-2 py-1.5 text-xs font-medium text-content-tinted">
        Recent maps
      </div>
      {recent.map(({ mindmap, title }) => (
        <Link
          key={mindmap.id}
          to="/spaces/$spaceId/mindmaps/$mindmapId"
          params={{ spaceId, mindmapId: mindmap.id }}
          search={{ projectId: "inbox" }}
          className="block truncate rounded-sm px-2 py-1.5 text-sm outline-hidden hover:bg-panel-hover focus-visible:bg-panel-hover"
          activeOptions={{ includeSearch: false }}
          activeProps={{ className: "font-medium text-accent" }}
        >
          {mindmapTitle(title)}
        </Link>
      ))}
    </HoverCard.Content>
  );
};

// The sidebar has its own search row; its strip has no room for the button.
export const SpaceNavLinks = ({
  spaceId,
  withSearch = false,
  className,
}: {
  spaceId: string;
  withSearch?: boolean;
  className?: string;
}) => {
  const isProjectsActive = useRouterState({
    select: (s) =>
      s.matches.some((m) => {
        const pathname = m.pathname as string;
        return pathname.includes("/dates") || pathname.includes("/projects");
      }),
  });

  const isTimelineActive = useRouterState({
    select: (s) =>
      s.matches.some((m) => (m.pathname as string).includes("/timeline")),
  });

  const isCalendarActive = useRouterState({
    select: (s) =>
      s.matches.some((m) => (m.pathname as string).includes("/calendar")),
  });

  const isMindmapsActive = useRouterState({
    select: (s) =>
      s.matches.some((m) => (m.pathname as string).includes("/mindmaps")),
  });

  return (
    <div className={cn("flex gap-1 desktop-macos:ml-20", className)}>
      {window.desktopApi && <DesktopHistoryButtons />}
      <div className="flex items-center gap-1 h-8 px-1.5 bg-panel-tinted ring-1 ring-ring rounded-lg desktop-macos:py-2 mt-2 [app-region:no-drag]">
        <Link
          to="/spaces/$spaceId/dates"
          params={{ spaceId }}
          className={linkClass(isProjectsActive)}
        >
          projects
        </Link>
        <Link
          to="/spaces/$spaceId/timeline"
          params={{ spaceId }}
          className={linkClass(isTimelineActive)}
        >
          timeline
        </Link>
        <Link
          to="/spaces/$spaceId/calendar"
          params={{ spaceId }}
          className={linkClass(isCalendarActive)}
        >
          calendar
        </Link>
        <HoverCard.Root openDelay={200} closeDelay={150}>
          <HoverCard.Trigger asChild>
            <Link
              to="/spaces/$spaceId/mindmaps"
              params={{ spaceId }}
              className={linkClass(isMindmapsActive)}
            >
              maps
            </Link>
          </HoverCard.Trigger>
          <HoverCard.Portal>
            <RecentMindmapsCard spaceId={spaceId} />
          </HoverCard.Portal>
        </HoverCard.Root>
        {withSearch && (
          <button
            type="button"
            aria-label="Search"
            title="Search (/)"
            onClick={openSearch}
            className={cn(linkClass(false), "cursor-pointer")}
          >
            <Search className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};
