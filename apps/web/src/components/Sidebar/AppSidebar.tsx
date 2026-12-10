import { useEffect, useRef, useState } from "react";
import {
  dropTargetForElements,
  type ElementDropTargetEventBasePayload,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { useAsyncSelector, useDB } from "@will-be-done/hyperdb/react";
import { projectsWithTaskStats } from "@will-be-done/slices/space";
import { restoreSpaceBackup } from "@/store/undo";
import { SidebarProjectTree } from "./SidebarProjectTree.tsx";
import {
  useCreateFolderInTree,
  useCreateProjectInTree,
} from "./useCreateInProjectTree.ts";
import { SpaceBlock } from "./SpaceBlock.tsx";
import {
  Sidebar,
  SidebarHeader,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar.tsx";
import { Link, useRouterState } from "@tanstack/react-router";
import { Route } from "@/routes/spaces.$spaceId.tsx";
import { format, startOfDay } from "date-fns";
import { useCurrentDate } from "@/components/DaysBoard/hooks.tsx";
import { cn } from "@/lib/utils.ts";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog.tsx";
import { generateTestBackup } from "@/lib/generateTestData.ts";
import { generateDemoBackup, markDemoGenerated } from "@/lib/demoData.ts";
import { isDemoMode } from "@/lib/demoMode";
import { asyncDispatch } from "@will-be-done/hyperdb";
import { captureWebAnalytics } from "@/lib/analytics";
import {
  canDropModelData,
  isActiveDropTarget,
  type DndModelData,
} from "@/lib/dnd/models";
import {
  CalendarDays,
  Eye,
  GanttChart,
  Network,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCanEditSpace } from "@/components/spaceRoleContext";
import { openSearch } from "@/components/Search/searchStore.ts";
import { ScrollArea } from "@/components/ui/scroll-area";

const CalendarIcon = () => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 15 15"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className="flex-shrink-0"
  >
    <rect
      x="1"
      y="2.5"
      width="13"
      height="11"
      rx="2"
      stroke="currentColor"
      strokeWidth="1.4"
    />
    <path
      d="M1 6.5h13"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
    />
    <path
      d="M4.5 1v3M10.5 1v3"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
    />
  </svg>
);

const InboxIcon = () => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 15 15"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className="flex-shrink-0"
  >
    <rect
      x="1.5"
      y="1.5"
      width="12"
      height="12"
      rx="1.5"
      stroke="currentColor"
      strokeWidth="1.3"
    />
    <path
      d="M1.5 9.5h4a2 2 0 004 0h4"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
    />
  </svg>
);

const useCloseMobileOnNav = () => {
  const { isMobile, setOpenMobile } = useSidebar();
  return isMobile ? () => setOpenMobile(false) : undefined;
};

const TodayNavItem = () => {
  const spaceId = Route.useParams().spaceId;
  const today = useCurrentDate();
  const dateStr = format(today, "yyyy-MM-dd");
  const weekday = format(today, "EEE");
  const dayNum = format(today, "d");
  const closeMobile = useCloseMobileOnNav();

  const isActive = useRouterState({
    select: (s) =>
      s.matches.some((m) => (m.params as Record<string, string>).date != null),
  });

  return (
    <Link
      to="/spaces/$spaceId/dates/$date"
      params={{ spaceId, date: dateStr }}
      onClick={closeMobile}
      className={cn(
        "flex items-center gap-2 px-2.5 py-2 rounded-lg ring-1 transition-colors min-h-[40px]",
        isActive
          ? "bg-accent/10 ring-accent/30 text-accent"
          : "ring-ring/40 text-content-tinted hover:text-content hover:bg-surface hover:ring-ring",
      )}
    >
      <CalendarIcon />
      <div className="flex flex-col min-w-0">
        <span className="text-[13px] font-medium leading-tight">Today</span>
        <span className="text-[10px] leading-tight opacity-50 tabular-nums">
          {weekday} {dayNum}
        </span>
      </div>
    </Link>
  );
};

const InboxNavItem = ({
  inboxId,
  notDoneCount,
}: {
  inboxId: string;
  notDoneCount: number;
}) => {
  const spaceId = Route.useParams().spaceId;
  const closeMobile = useCloseMobileOnNav();
  const ref = useRef<HTMLAnchorElement>(null);
  const [isOver, setIsOver] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    const data: DndModelData = { modelId: inboxId, modelType: "project" };
    const updateDropIndicator = (args: ElementDropTargetEventBasePayload) => {
      setIsOver(isActiveDropTarget(args));
    };

    return dropTargetForElements({
      element,
      canDrop: ({ source }) =>
        source.data.modelType !== "project" &&
        canDropModelData(source.data, data),
      getData: () => data,
      onDragEnter: updateDropIndicator,
      onDrag: updateDropIndicator,
      onDropTargetChange: updateDropIndicator,
      onDragLeave: () => setIsOver(false),
      onDrop: () => setIsOver(false),
    });
  }, [inboxId]);

  const isActive = useRouterState({
    select: (s) =>
      s.matches.some(
        (m) =>
          (m.params as Record<string, string>).projectId === inboxId ||
          (m.params as Record<string, string>).projectId === "inbox",
      ),
  });

  return (
    <Link
      ref={ref}
      to="/spaces/$spaceId/projects/$projectId"
      params={{ spaceId, projectId: inboxId }}
      onClick={closeMobile}
      className={cn(
        "flex items-center gap-2 px-2.5 py-2 rounded-lg ring-1 transition-colors min-h-[40px]",
        isActive
          ? "bg-accent/10 ring-accent/30 text-accent"
          : "ring-ring/40 text-content-tinted hover:text-content hover:bg-surface hover:ring-ring",
        isOver && "ring-2 ring-accent bg-accent/10",
      )}
    >
      <InboxIcon />
      <div className="flex flex-col min-w-0 flex-1">
        <span className="text-[13px] font-medium leading-tight">Inbox</span>
        {notDoneCount > 0 && (
          <span className="text-[10px] leading-tight opacity-50 tabular-nums">
            {notDoneCount}
          </span>
        )}
      </div>
    </Link>
  );
};

// Phones only; elsewhere search sits in the floating view tabs.
const SearchNavItem = () => {
  const closeMobile = useCloseMobileOnNav();

  return (
    <button
      type="button"
      aria-label="Search"
      onClick={() => {
        closeMobile?.();
        openSearch();
      }}
      className="mb-1.5 flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 sm:hidden desktop-macos:hidden text-[12px] text-content-tinted ring-1 ring-ring/40 transition-colors hover:bg-surface hover:text-content hover:ring-ring"
    >
      <Search className="size-3.5 shrink-0" />
      <span className="flex-1 text-left">Search</span>
      <kbd className="font-sans opacity-50 max-sm:hidden">/</kbd>
    </button>
  );
};

const TrashNavItem = () => {
  const spaceId = Route.useParams().spaceId;
  const closeMobile = useCloseMobileOnNav();
  const isActive = useRouterState({
    select: (s) =>
      s.matches.some((m) => (m.pathname as string).endsWith("/trash")),
  });

  return (
    <Link
      to="/spaces/$spaceId/trash"
      params={{ spaceId }}
      onClick={closeMobile}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition-colors",
        isActive
          ? "bg-accent/10 text-accent"
          : "text-content-tinted/70 hover:bg-surface hover:text-content",
      )}
    >
      <Trash2 className="size-3.5 shrink-0" />
      Trash
    </Link>
  );
};

const ViewNavItem = ({
  to,
  label,
  icon,
}: {
  to:
    | "/spaces/$spaceId/timeline"
    | "/spaces/$spaceId/calendar"
    | "/spaces/$spaceId/mindmaps";
  label: string;
  icon: React.ReactNode;
}) => {
  const spaceId = Route.useParams().spaceId;
  const closeMobile = useCloseMobileOnNav();
  const path = to.slice(to.lastIndexOf("/"));
  const isActive = useRouterState({
    select: (s) => s.matches.some((m) => (m.pathname as string).includes(path)),
  });

  return (
    <Link
      to={to}
      params={{ spaceId }}
      onClick={closeMobile}
      className={cn(
        "flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-[12px] font-medium ring-1 transition-colors",
        isActive
          ? "bg-accent/10 ring-accent/30 text-accent"
          : "ring-ring/40 text-content-tinted hover:text-content hover:bg-surface hover:ring-ring",
      )}
    >
      {icon}
      {label}
    </Link>
  );
};

// The other views, for phones, which have no view switcher in the header.
const ViewNavItems = () => {
  return (
    <div className="mt-1.5 grid grid-cols-3 gap-1.5 sm:hidden desktop-macos:hidden">
      <ViewNavItem
        to="/spaces/$spaceId/timeline"
        label="Timeline"
        icon={<GanttChart className="size-3.5 shrink-0" />}
      />
      <ViewNavItem
        to="/spaces/$spaceId/calendar"
        label="Calendar"
        icon={<CalendarDays className="size-3.5 shrink-0" />}
      />
      <ViewNavItem
        to="/spaces/$spaceId/mindmaps"
        label="Maps"
        icon={<Network className="size-3.5 shrink-0" />}
      />
    </div>
  );
};

export const AppSidebar = () => {
  const canEdit = useCanEditSpace();
  const { guest } = Route.useLoaderData();
  const createProjectInTree = useCreateProjectInTree();
  const createFolderInTree = useCreateFolderInTree();
  const today = useCurrentDate();
  const currentDate = startOfDay(today).getTime();
  const { data: projects = [] } = useAsyncSelector({
    selector: projectsWithTaskStats,
    args: { currentDate },
  });
  const inbox = projects.find(({ project }) => project.isInbox);

  const handleAddProjectClick = async () => {
    const project = await createProjectInTree();
    if (project) {
      captureWebAnalytics({
        name: "project_created",
        properties: { creation_method: "web" },
      });
    }
  };

  return (
    <Sidebar
      side="left"
      collapsible="offcanvas"
      // Starts below the view tabs, which float at the window's corner (see
      // LayoutWithSidebar).
      className="top-12 h-auto pb-2 pl-2 group-data-[side=left]:border-r-0 [&_[data-slot=sidebar-inner]]:overflow-hidden [&_[data-slot=sidebar-inner]]:rounded-xl [&_[data-slot=sidebar-inner]]:bg-panel-tinted [&_[data-slot=sidebar-inner]]:ring-1 [&_[data-slot=sidebar-inner]]:ring-ring"
    >
      <SidebarRail className="mb-2 after:inset-y-3" />
      <SidebarHeader className="px-2 pt-2 pb-0 gap-0">
        <SearchNavItem />
        {/* Today + Inbox */}
        <div className="grid grid-cols-2 gap-1.5">
          <TodayNavItem />
          {inbox && (
            <InboxNavItem
              inboxId={inbox.project.id}
              notDoneCount={inbox.notDoneCount}
            />
          )}
        </div>
        <ViewNavItems />

        {/* Divider + Projects label */}
        <div className="px-1 pt-3 pb-2">
          <div className="h-px bg-ring/40" />
          <div className="mt-3 flex items-center justify-between px-2">
            <span className="text-[10px] uppercase tracking-widest text-subheader font-semibold">
              Projects
            </span>
            {canEdit ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="New project or folder"
                    className="-my-1 flex size-5 cursor-pointer items-center justify-center rounded text-content-tinted/60 transition-colors hover:bg-surface hover:text-accent data-[state=open]:text-accent"
                  >
                    <Plus className="size-3.5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onSelect={() => void handleAddProjectClick()}
                  >
                    New project
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void createFolderInTree()}>
                    New folder
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <span
                className="flex items-center gap-1.5 text-[12px] text-content-tinted/60"
                title={
                  guest
                    ? "You're viewing a shared link. Changes need an invite."
                    : "You were invited to view this space. Ask an admin for edit access."
                }
              >
                <Eye className="h-3.5 w-3.5" aria-hidden />
                View only
              </span>
            )}
          </div>
        </div>
      </SidebarHeader>

      {/* The right margin keeps the scrollbar clear of the sidebar rail. */}
      <ScrollArea
        rootClassName="flex-1 min-h-0 mr-2"
        className="flex flex-col gap-1 pl-2 pt-1 pb-3"
      >
        <SidebarProjectTree stats={projects} />
      </ScrollArea>

      <div className="px-2 pb-2 pt-1.5 border-t border-ring/40">
        <TrashNavItem />
      </div>

      {import.meta.env.DEV && <GenerateTestDataButton />}

      <SpaceBlock />
    </Sidebar>
  );
};

const GenerateTestDataButton = () => {
  const db = useDB();
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState("5");
  const [sections, setSections] = useState("3");
  const [done, setDone] = useState("10");
  const [todo, setTodo] = useState("10");

  const handleGenerate = () => {
    const n = parseInt(projects, 10) || 0;
    const m = parseInt(sections, 10) || 0;
    const k = parseInt(done, 10) || 0;
    const l = parseInt(todo, 10) || 0;

    const backup = generateTestBackup(n, m, k, l);
    void restoreSpaceBackup(db, backup);
    setOpen(false);
  };

  const inputClass =
    "w-full rounded-md border border-ring bg-surface px-3 py-2 text-sm text-content placeholder:text-content-tinted/50 outline-none transition-shadow focus:ring-2 focus:ring-accent/40 focus:border-accent/60";

  return (
    <>
      <div className="flex items-center justify-center gap-3 pb-2">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="cursor-pointer text-[11px] text-content-tinted/40 hover:text-accent transition-colors"
        >
          [DEV] Generate Test Data
        </button>
        <button
          type="button"
          onClick={() => {
            if (
              window.confirm(
                "Replace all data in this space with the demo data? This can't be undone.",
              )
            ) {
              void (async () => {
                await restoreSpaceBackup(db, generateDemoBackup());
                // Otherwise the next start can replace it as stale.
                if (isDemoMode()) {
                  await asyncDispatch(
                    db,
                    markDemoGenerated({ at: Date.now() }),
                  );
                }
              })();
            }
          }}
          className="cursor-pointer text-[11px] text-content-tinted/40 hover:text-accent transition-colors"
        >
          [DEV] Load Demo Data
        </button>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="bg-popover rounded-xl ring-1 ring-dialog-border border-none gap-5 sm:max-w-sm [&>button]:text-content-tinted">
          <DialogHeader>
            <DialogTitle className="text-[15px] font-semibold text-content">
              Generate Test Data
            </DialogTitle>
            <DialogDescription className="text-[13px] text-content-tinted">
              This will replace all existing data in this space.
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleGenerate();
            }}
            className="flex flex-col gap-3"
          >
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-content-tinted">Projects</span>
              <input
                type="number"
                min="0"
                value={projects}
                onChange={(e) => setProjects(e.target.value)}
                className={inputClass}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-content-tinted">
                Sections per project
              </span>
              <input
                type="number"
                min="0"
                value={sections}
                onChange={(e) => setSections(e.target.value)}
                className={inputClass}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-content-tinted">
                Done tasks per section
              </span>
              <input
                type="number"
                min="0"
                value={done}
                onChange={(e) => setDone(e.target.value)}
                className={inputClass}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[12px] text-content-tinted">
                Todo tasks per section
              </span>
              <input
                type="number"
                min="0"
                value={todo}
                onChange={(e) => setTodo(e.target.value)}
                className={inputClass}
              />
            </label>

            <DialogFooter className="mt-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="cursor-pointer rounded-md px-3.5 py-1.5 text-[13px] font-medium text-content-tinted transition-colors hover:text-content hover:bg-white/[0.05]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="cursor-pointer rounded-md bg-accent px-3.5 py-1.5 text-[13px] font-semibold text-white shadow-sm transition-colors hover:bg-accent/85"
              >
                Generate
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
};
