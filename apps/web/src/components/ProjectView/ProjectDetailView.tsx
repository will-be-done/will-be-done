import { useCanEditSpace } from "@/components/spaceRoleContext";
import {
  useAsyncDispatch,
  useAsyncSelector,
} from "@will-be-done/hyperdb/react";
import {
  deleteProjects,
  inboxProjectId as getInboxProjectId,
  projectBackgroundParentId,
  projectAncestors,
  projectByIdOrDefault,
  updateProject,
} from "@will-be-done/slices/space";
import { ProjectTaskPanel } from "@/components/ProjectView/ProjectTaskPanel.tsx";
import { ProjectItemsList } from "@/components/ProjectItemsList/ProjectItemList.tsx";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover.tsx";
import {
  EmojiPicker,
  EmojiPickerContent,
  EmojiPickerSearch,
} from "@/components/ui/emoji-picker.tsx";
import { useMemo, useState, useEffect } from "react";
import { promptDialog } from "@/components/ui/prompt-dialog-service";
import { Stash } from "@/components/Stash/Stash.tsx";
import { useStashDesktopOffset } from "@/components/Stash/useStashDesktopOffset.ts";
import { ProjectIcon } from "@/components/ui/emoji";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useUndoToast } from "@/store/undo";
import { Columns3, List, Palette } from "lucide-react";
import { cn } from "@/lib/utils.ts";
import {
  type ProjectViewMode,
  useProjectViewMode,
  useProjectViewModes,
} from "@/components/ProjectView/ProjectsViewStore.ts";
import { ProjectAppearance } from "@/components/ProjectView/ProjectAppearance.tsx";
import { SurfaceBackground } from "@/components/Background/Background.tsx";
import {
  useBackground,
  backdropProps,
  type Background,
} from "@/components/Background/useBackground.ts";

const DeleteIcon = () => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 12 13"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      d="M9.41667 2.91667V10.5C9.41667 10.7873 9.30253 11.0629 9.09937 11.266C8.8962 11.4692 8.62065 11.5833 8.33333 11.5833H2.91667C2.62935 11.5833 2.3538 11.4692 2.15063 11.266C1.94747 11.0629 1.83333 10.7873 1.83333 10.5V2.91667M0.75 2.91667H10.5M3.45833 2.91667V1.83333C3.45833 1.54602 3.57247 1.27047 3.77563 1.0673C3.9788 0.864137 4.25435 0.75 4.54167 0.75H6.70833C6.99565 0.75 7.2712 0.864137 7.47437 1.0673C7.67753 1.27047 7.79167 1.54602 7.79167 1.83333V2.91667"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const SM_BREAKPOINT = 640;

function useIsSmallScreen() {
  const [isSmall, setIsSmall] = useState(
    () => window.innerWidth < SM_BREAKPOINT,
  );
  useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${SM_BREAKPOINT - 1}px)`);
    const onChange = () => setIsSmall(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return isSmall;
}

const ViewModeToggle = ({
  mode,
  onChange,
}: {
  mode: ProjectViewMode;
  onChange: (mode: ProjectViewMode) => void;
}) => (
  <div className="flex items-center rounded-md bg-content/5 p-0.5">
    {(
      [
        { value: "board", label: "Board view", Icon: Columns3 },
        { value: "list", label: "List view", Icon: List },
      ] as const
    ).map(({ value, label, Icon }) => (
      <button
        key={value}
        type="button"
        title={label}
        aria-label={label}
        aria-pressed={mode === value}
        onClick={() => onChange(value)}
        className={cn(
          "flex size-6 cursor-pointer items-center justify-center rounded transition-colors",
          mode === value
            ? "bg-panel text-content shadow-sm"
            : "text-content-tinted hover:text-content",
        )}
      >
        <Icon className="size-3.5" />
      </button>
    ))}
  </div>
);

const ProjectDetailContent = ({
  projectId,
  background,
}: {
  projectId: string;
  background: Background | undefined;
}) => {
  const dispatch = useAsyncDispatch();
  const deleteWithUndo = useUndoToast();
  const scrollRestorationId = useMemo(
    () => `project-view-scroll-${projectId}`,
    [projectId],
  );
  const { data: project } = useAsyncSelector({
    selector: projectByIdOrDefault,
    args: { id: projectId },
  });
  const { data: ancestors = [] } = useAsyncSelector({
    selector: projectAncestors,
    args: { id: projectId },
  });

  const handleDeleteClick = () => {
    if (!project) return;
    void deleteWithUndo(() => dispatch(deleteProjects({ ids: [project.id] })));
  };

  const handleTitleClick = async () => {
    if (!project) return;
    const newTitle = await promptDialog(
      "Enter new project title",
      project.title,
    );
    if (newTitle == "" || newTitle == null) return;
    await dispatch(
      updateProject({ id: project.id, project: { title: newTitle } }),
    );
  };

  const isSmallScreen = useIsSmallScreen();
  const canEdit = useCanEditSpace();
  const viewMode = useProjectViewMode(projectId);
  const setProjectViewMode = useProjectViewModes(
    (state) => state.setProjectViewMode,
  );
  const isList = isSmallScreen || viewMode === "list";

  if (!project) return null;

  return (
    <ScrollArea
      data-scroll-restoration-id={scrollRestorationId}
      rootClassName="h-full"
      className={cn("flex flex-col", !isList && "sm:overflow-y-hidden")}
      id="main-scrollable-area"
    >
      <div className="pointer-events-none absolute top-0 left-0 right-0 z-0 h-4" />
      {/* Header */}
      <div className="sm:flex-shrink-0 w-full pt-11 sm:pt-[calc(1.25rem+var(--tabs-inset,0px))] sm:pr-(--details-inset) mb-6">
        <div className="max-w-lg mx-auto px-4">
          <div className="flex items-start gap-3">
            <div className="flex min-w-0 items-start gap-3 rounded-xl bg-panel-tinted px-3 py-1.5 shadow-lg">
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="flex h-[1.25em] items-center self-center text-3xl flex-shrink-0 cursor-pointer hover:opacity-80 transition-opacity"
                  >
                    <ProjectIcon icon={project.icon} />
                  </button>
                </PopoverTrigger>
                <PopoverContent className="z-50 w-fit p-0">
                  <EmojiPicker
                    className="h-[326px] rounded-lg shadow-md"
                    onEmojiSelect={({ emoji }) => {
                      void dispatch(
                        updateProject({
                          id: project.id,
                          project: { icon: emoji },
                        }),
                      );
                    }}
                  >
                    <EmojiPickerSearch />
                    <EmojiPickerContent />
                  </EmojiPicker>
                </PopoverContent>
              </Popover>

              <button
                type="button"
                onClick={() => void handleTitleClick()}
                className="flex-1 min-w-0 text-left cursor-pointer"
              >
                {ancestors.length > 0 && (
                  <div className="truncate text-xs text-content-tinted">
                    {ancestors.map((row) => row.title).join(" / ")}
                  </div>
                )}
                <h1
                  title={project.title}
                  className="truncate text-3xl font-bold text-content leading-tight hover:text-primary transition-colors"
                >
                  {project.title}
                </h1>
              </button>

              <div className="flex flex-shrink-0 items-center gap-3 self-center pl-1">
                {!isSmallScreen && (
                  <ViewModeToggle
                    mode={viewMode}
                    onChange={(mode) => setProjectViewMode(project.id, mode)}
                  />
                )}
                {canEdit && (
                  <>
                    <Popover>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          title="Customize project"
                          aria-label="Customize project"
                          className="cursor-pointer text-content-tinted hover:text-content transition-colors flex justify-center items-center"
                        >
                          <Palette className="size-4" />
                        </button>
                      </PopoverTrigger>
                      <PopoverContent align="end" className="z-50 w-fit p-3">
                        <ProjectAppearance
                          project={project}
                          background={background}
                        />
                      </PopoverContent>
                    </Popover>
                    <button
                      onClick={handleDeleteClick}
                      type="button"
                      className="cursor-pointer text-content-tinted hover:text-notice transition-colors flex justify-center items-center"
                    >
                      <DeleteIcon />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {isList ? (
        <div className="w-full sm:pr-(--details-inset)">
          <div className="max-w-lg mx-auto px-4 pb-4">
            <ProjectTaskPanel projectId={projectId} embedded />
          </div>
        </div>
      ) : (
        <ScrollArea rootClassName="flex-1 min-h-0" className="flex pb-4">
          <div className="min-w-max h-full pl-4 pr-[calc(1rem+var(--details-inset,0px))]">
            <ProjectItemsList project={project} isFocusRegion={false} />
          </div>
        </ScrollArea>
      )}
    </ScrollArea>
  );
};

export const ProjectDetailView = ({ projectId }: { projectId: string }) => {
  const { data: inboxProjectId = "" } = useAsyncSelector({
    selector: getInboxProjectId,
    args: {},
  });
  const stashOffset = useStashDesktopOffset();
  const realProjectId = useMemo(() => {
    return projectId === "inbox" ? inboxProjectId : projectId;
  }, [projectId, inboxProjectId]);
  const background = useBackground(projectBackgroundParentId(realProjectId));

  return (
    <div
      data-focus-region-direction="row"
      {...backdropProps(background)}
      className="relative isolate h-full min-w-0 overflow-hidden"
    >
      <SurfaceBackground current={background} coverWindow />
      <Stash belowViewTabs />
      <div
        className="h-full min-w-0"
        style={{
          marginLeft: stashOffset ? `${stashOffset}px` : undefined,
          width: stashOffset ? `calc(100% - ${stashOffset}px)` : undefined,
          transition: "margin-left 200ms ease-out, width 200ms ease-out",
        }}
      >
        <ProjectDetailContent
          projectId={realProjectId}
          background={background}
        />
      </div>
    </div>
  );
};
