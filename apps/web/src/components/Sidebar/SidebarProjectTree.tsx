import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import ReactDOM from "react-dom";
import { Link, useRouterState } from "@tanstack/react-router";
import { monitorForElements } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import {
  useAsyncDispatch,
  useAsyncSelector,
} from "@will-be-done/hyperdb/react";
import {
  deleteProjectFolders,
  moveProjectTreeNode,
  projectTree,
  projectTreeNodeOf,
  updateProjectFolder,
  type Project,
  type ProjectFolder,
  type ProjectTreeNode,
  type ProjectWithTaskStats,
} from "@will-be-done/slices/space";
import { ChevronRight, MoreHorizontal } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import { Route } from "@/routes/spaces.$spaceId.tsx";
import { useSidebar } from "@/components/ui/sidebar.tsx";
import { ProjectIcon } from "@/components/ui/emoji";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { promptDialog } from "@/components/ui/prompt-dialog-service";
import { useUndoToast } from "@/store/undo";
import type { DndModelData } from "@/lib/dnd/models";
import {
  isTreeDragData,
  treePlacementOf,
  useTreeRowDnd,
  type TreeDrop,
  type TreeRowDndState,
} from "./projectTreeDnd.ts";
import { ProjectTreeMoveDialog } from "./ProjectTreeMoveDialog.tsx";
import {
  useCreateFolderInTree,
  useCreateProjectInTree,
} from "./useCreateInProjectTree.ts";

export const folderEmoji = "📁";

type Counts = { notDone: number; overdue: number };
type CountsById = ReadonlyMap<string, Counts>;

const subtreeCounts = (node: ProjectTreeNode, counts: CountsById): Counts =>
  node.children.reduce(
    (total, child) => {
      const childCounts = subtreeCounts(child, counts);
      return {
        notDone: total.notDone + childCounts.notDone,
        overdue: total.overdue + childCounts.overdue,
      };
    },
    node.kind === "project"
      ? (counts.get(node.project.id) ?? { notDone: 0, overdue: 0 })
      : { notDone: 0, overdue: 0 },
  );

const collapsedStorageKey = (spaceId: string) =>
  `sidebar-collapsed-project-tree:${spaceId}`;

// Per device: toggling a folder is not worth a synced write.
function useCollapsedIds(spaceId: string) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => {
    try {
      const stored = localStorage.getItem(collapsedStorageKey(spaceId));
      return new Set(stored ? (JSON.parse(stored) as string[]) : []);
    } catch {
      return new Set();
    }
  });

  const toggle = useCallback(
    (id: string, value?: boolean) => {
      setCollapsed((current) => {
        const next = new Set(current);
        if (value ?? !next.has(id)) next.add(id);
        else next.delete(id);
        try {
          localStorage.setItem(
            collapsedStorageKey(spaceId),
            JSON.stringify([...next]),
          );
        } catch {
          // Storage can be unavailable; the state still applies in memory.
        }
        return next;
      });
    },
    [spaceId],
  );

  return [collapsed, toggle] as const;
}

const DropIndicator = ({ treeDrop }: { treeDrop: TreeDrop | null }) =>
  treeDrop === "before" || treeDrop === "after" ? (
    <div
      className={cn(
        "pointer-events-none absolute right-0 left-0 h-[2px] rounded-full bg-accent",
        treeDrop === "before" ? "top-[-2px]" : "bottom-[-2px]",
      )}
    />
  ) : null;

const DragPreview = ({
  icon,
  title,
  dndState,
}: {
  icon: ReactNode;
  title: string;
  dndState: TreeRowDndState;
}) =>
  dndState.type === "preview"
    ? ReactDOM.createPortal(
        <div
          className="flex items-center rounded-lg bg-panel px-2 py-1.5 ring-1 ring-ring"
          style={
            {
              boxSizing: "border-box",
              width: dndState.rect.width,
              height: dndState.rect.height,
            } satisfies CSSProperties
          }
        >
          <span className="mr-2 flex-shrink-0 text-base">{icon}</span>
          <span className="overflow-hidden text-sm text-ellipsis whitespace-nowrap text-content">
            {title}
          </span>
        </div>,
        dndState.container,
      )
    : null;

const CountBadge = ({ counts }: { counts: Counts }) =>
  counts.notDone > 0 || counts.overdue > 0 ? (
    <span className="flex items-center gap-1 text-xs tabular-nums text-content-tinted">
      {counts.overdue > 0 && (
        <>
          <span className="text-notice">{counts.overdue}</span>
          <span className="text-content-tinted/50">|</span>
        </>
      )}
      <span>{counts.notDone}</span>
    </span>
  ) : null;

const Chevron = ({
  collapsed,
  onToggle,
}: {
  collapsed: boolean;
  onToggle: () => void;
}) => (
  <button
    type="button"
    aria-label={collapsed ? "Expand" : "Collapse"}
    onClick={(e) => {
      e.preventDefault();
      e.stopPropagation();
      onToggle();
    }}
    className="-ml-1 flex size-4 flex-shrink-0 cursor-pointer items-center justify-center rounded text-content-tinted/60 hover:text-content"
  >
    <ChevronRight
      className={cn("size-3.5 transition-transform", !collapsed && "rotate-90")}
    />
  </button>
);

type RowMenuItem = { label: string; onSelect: () => void; danger?: boolean };

// Takes no room until the row is hovered, then slides in and pushes the
// counts aside. Touch screens cannot hover, so it always shows there.
const RowMenu = ({ items }: { items: RowMenuItem[] }) => (
  <DropdownMenu>
    <span
      className={cn(
        "-ml-2 flex w-0 flex-shrink-0 translate-x-2 overflow-hidden opacity-0 transition-[width,margin,opacity,translate] duration-150 ease-out",
        "group-hover/row:w-5 group-hover/row:ml-0 group-hover/row:translate-x-0 group-hover/row:opacity-100",
        "focus-within:w-5 focus-within:ml-0 focus-within:translate-x-0 focus-within:opacity-100",
        "has-[[data-state=open]]:w-5 has-[[data-state=open]]:ml-0 has-[[data-state=open]]:translate-x-0 has-[[data-state=open]]:opacity-100",
        "pointer-coarse:w-5 pointer-coarse:ml-0 pointer-coarse:translate-x-0 pointer-coarse:opacity-100",
      )}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="More actions"
          onClick={(e) => e.stopPropagation()}
          className="flex size-5 flex-shrink-0 cursor-pointer items-center justify-center rounded text-content-tinted hover:text-content"
        >
          <MoreHorizontal className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
    </span>
    <DropdownMenuContent align="start" onClick={(e) => e.stopPropagation()}>
      {items.map((item, index) => (
        <div key={item.label}>
          {item.danger && index > 0 && <DropdownMenuSeparator />}
          <DropdownMenuItem
            variant={item.danger ? "destructive" : "default"}
            onSelect={item.onSelect}
          >
            {item.label}
          </DropdownMenuItem>
        </div>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);

type TreeActions = {
  counts: CountsById;
  collapsed: ReadonlySet<string>;
  toggle: (id: string, value?: boolean) => void;
  menuItems: (node: ProjectTreeNode) => RowMenuItem[];
};

const rowIndent = (depth: number) => ({ paddingLeft: 12 + depth * 14 });

const ProjectRow = ({
  node,
  project,
  depth,
  ancestorIds,
  actions,
}: {
  node: ProjectTreeNode;
  project: Project;
  depth: number;
  ancestorIds: string[];
  actions: TreeActions;
}) => {
  const spaceId = Route.useParams().spaceId;
  const { isMobile, setOpenMobile } = useSidebar();
  const ref = useRef<HTMLDivElement>(null);
  const modelData = useMemo<DndModelData>(
    () => ({ modelId: project.id, modelType: "project" }),
    [project.id],
  );
  const { treeDrop, isModelOver, dndState } = useTreeRowDnd({
    ref,
    id: project.id,
    ancestorIds,
    modelData,
  });
  const isActive = useRouterState({
    select: (s) =>
      s.matches.some(
        (m) => (m.params as Record<string, string>).projectId === project.id,
      ),
  });
  const hasChildren = node.children.length > 0;
  const isCollapsed = actions.collapsed.has(project.id);
  const counts =
    hasChildren && isCollapsed
      ? subtreeCounts(node, actions.counts)
      : (actions.counts.get(project.id) ?? { notDone: 0, overdue: 0 });

  return (
    <div ref={ref} className="group/row relative">
      <DropIndicator treeDrop={treeDrop} />
      <Link
        ref={(el) => {
          if (el) el.draggable = false;
        }}
        to="/spaces/$spaceId/projects/$projectId"
        params={{ spaceId, projectId: project.id }}
        onClick={isMobile ? () => setOpenMobile(false) : undefined}
        style={rowIndent(depth)}
        className={cn(
          "flex min-h-[40px] w-full items-center gap-2 rounded-lg py-2 pr-2 text-sm transition-colors",
          isActive
            ? "bg-accent/10 text-accent"
            : "text-content-tinted hover:bg-surface-elevated hover:text-content",
          (isModelOver || treeDrop === "inside") &&
            "bg-accent/10 ring-2 ring-accent",
          dndState.type === "dragging" && "opacity-50",
        )}
      >
        {hasChildren ? (
          <Chevron
            collapsed={isCollapsed}
            onToggle={() => actions.toggle(project.id)}
          />
        ) : (
          depth > 0 && <span className="-ml-1 size-4 flex-shrink-0" />
        )}
        <span className="flex-shrink-0 text-base">
          <ProjectIcon icon={project.icon} />
        </span>
        <span className="flex-1 truncate">{project.title}</span>
        <CountBadge counts={counts} />
        <RowMenu items={actions.menuItems(node)} />
      </Link>
      <DragPreview
        icon={<ProjectIcon icon={project.icon} />}
        title={project.title}
        dndState={dndState}
      />
    </div>
  );
};

const FolderRow = ({
  node,
  folder,
  depth,
  ancestorIds,
  actions,
}: {
  node: ProjectTreeNode;
  folder: ProjectFolder;
  depth: number;
  ancestorIds: string[];
  actions: TreeActions;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const { treeDrop, dndState } = useTreeRowDnd({
    ref,
    id: folder.id,
    ancestorIds,
  });
  const isCollapsed = actions.collapsed.has(folder.id);

  return (
    <div ref={ref} className="group/row relative">
      <DropIndicator treeDrop={treeDrop} />
      <div
        role="button"
        tabIndex={0}
        aria-expanded={!isCollapsed}
        onClick={() => actions.toggle(folder.id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            actions.toggle(folder.id);
          }
        }}
        style={rowIndent(depth)}
        className={cn(
          "flex min-h-[40px] w-full cursor-pointer items-center gap-2 rounded-lg py-2 pr-2 text-sm text-content-tinted transition-colors select-none hover:bg-surface-elevated hover:text-content",
          treeDrop === "inside" && "bg-accent/10 ring-2 ring-accent",
          dndState.type === "dragging" && "opacity-50",
        )}
      >
        <Chevron
          collapsed={isCollapsed}
          onToggle={() => actions.toggle(folder.id)}
        />
        <span className="flex-shrink-0 text-base">
          <ProjectIcon icon={folderEmoji} />
        </span>
        <span className="flex-1 truncate">{folder.title}</span>
        {isCollapsed && (
          <CountBadge counts={subtreeCounts(node, actions.counts)} />
        )}
        <RowMenu items={actions.menuItems(node)} />
      </div>
      <DragPreview
        icon={<ProjectIcon icon={folderEmoji} />}
        title={folder.title}
        dndState={dndState}
      />
    </div>
  );
};

const TreeRows = ({
  nodes,
  depth,
  ancestorIds,
  actions,
}: {
  nodes: readonly ProjectTreeNode[];
  depth: number;
  ancestorIds: string[];
  actions: TreeActions;
}) =>
  nodes.map((node) => {
    const id = projectTreeNodeOf(node).id;
    const rowAncestorIds = [...ancestorIds, id];
    const showChildren = node.children.length > 0 && !actions.collapsed.has(id);
    return (
      <div key={id} className="flex flex-col gap-1">
        {node.kind === "project" ? (
          <ProjectRow
            node={node}
            project={node.project}
            depth={depth}
            ancestorIds={rowAncestorIds}
            actions={actions}
          />
        ) : (
          <FolderRow
            node={node}
            folder={node.folder}
            depth={depth}
            ancestorIds={rowAncestorIds}
            actions={actions}
          />
        )}
        {showChildren && (
          <TreeRows
            nodes={node.children}
            depth={depth + 1}
            ancestorIds={rowAncestorIds}
            actions={actions}
          />
        )}
      </div>
    );
  });

export const SidebarProjectTree = ({
  stats,
}: {
  stats: readonly ProjectWithTaskStats[];
}) => {
  const spaceId = Route.useParams().spaceId;
  const dispatch = useAsyncDispatch();
  const deleteWithUndo = useUndoToast();
  const createProjectIn = useCreateProjectInTree();
  const createFolderIn = useCreateFolderInTree();
  const [moving, setMoving] = useState<ProjectTreeNode | null>(null);
  const [collapsed, toggle] = useCollapsedIds(spaceId);
  const { data: roots = [] } = useAsyncSelector({
    selector: projectTree,
    args: {},
  });

  useEffect(
    () =>
      monitorForElements({
        canMonitor: ({ source }) => isTreeDragData(source.data),
        onDrop: ({ source, location }) => {
          if (!isTreeDragData(source.data)) return;
          const placement = treePlacementOf(
            location.current.dropTargets[0]?.data,
          );
          if (!placement) return;
          if ("parentId" in placement && placement.parentId) {
            toggle(placement.parentId, false);
          }
          void dispatch(
            moveProjectTreeNode({
              id: source.data.projectTreeNodeId,
              placement,
            }),
          );
        },
      }),
    [dispatch, toggle],
  );

  const actions: TreeActions = {
    counts: new Map(
      stats.map(({ project, notDoneCount, overdueCount }) => [
        project.id,
        { notDone: notDoneCount, overdue: overdueCount },
      ]),
    ),
    collapsed,
    toggle,
    menuItems: (node) => {
      const id = projectTreeNodeOf(node).id;
      const expand = () => toggle(id, false);
      const common: RowMenuItem[] = [
        {
          label: node.kind === "folder" ? "New project" : "New sub-project",
          onSelect: () => void createProjectIn(id).then(expand),
        },
        {
          label: "New folder",
          onSelect: () => void createFolderIn(id).then(expand),
        },
        { label: "Move to…", onSelect: () => setMoving(node) },
      ];
      if (node.kind === "project") return common;
      const folder = node.folder;
      return [
        {
          label: "Rename",
          onSelect: () =>
            void (async () => {
              const title = await promptDialog(
                "Enter folder title",
                folder.title,
              );
              if (!title) return;
              await dispatch(
                updateProjectFolder({ id: folder.id, folder: { title } }),
              );
            })(),
        },
        ...common,
        {
          label: "Delete folder",
          danger: true,
          onSelect: () =>
            void deleteWithUndo(() =>
              dispatch(deleteProjectFolders({ ids: [folder.id] })),
            ),
        },
      ];
    },
  };

  return (
    <>
      <TreeRows nodes={roots} depth={0} ancestorIds={[]} actions={actions} />
      {moving && (
        <ProjectTreeMoveDialog
          node={moving}
          roots={roots}
          onClose={() => setMoving(null)}
          onMove={(placement) => {
            if (placement.parentId) toggle(placement.parentId, false);
            void dispatch(
              moveProjectTreeNode({
                id: projectTreeNodeOf(moving).id,
                placement,
              }),
            );
          }}
        />
      )}
    </>
  );
};
