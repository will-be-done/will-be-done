import { useEffect, useMemo, useRef, useState } from "react";
import { useAsyncDispatch } from "@will-be-done/hyperdb/react";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import {
  createProjectSection,
  createTaskInSection,
  deleteProjectSections,
  doneProjectSectionItemsForDisplay,
  moveLeft,
  moveRight,
  projectByIdOrDefault,
  projectSectionsByProjectId,
  projectSectionByIdOrDefault,
  projectSectionItemsForDisplayChildren,
  updateProjectSection,
} from "@will-be-done/slices/space";
import { PreloadedTaskComp } from "@/components/Task/Task.tsx";
import {
  buildFocusKey,
  focusTaskTitleTextareaByKey,
  prepareTextInputFocus,
  useFocusStore,
} from "@/store/focusSlice.ts";
import { cn } from "@/lib/utils.ts";
import {
  dropTargetForElements,
  type ElementDropTargetEventBasePayload,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import {
  type DndModelData,
  canDropModelData,
  isActiveDropTarget,
} from "@/lib/dnd/models";
import invariant from "tiny-invariant";
import { promptDialog } from "@/components/ui/prompt-dialog-service";
import { captureWebAnalytics } from "@/lib/analytics";
import { ProjectIcon } from "@/components/ui/emoji";
import { useUndoToast } from "@/store/undo";
import { ScrollArea } from "@/components/ui/scroll-area";

const ArrowUp = () => (
  <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
    <path
      d="M4 7V1M1 4l3-3 3 3"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const ArrowDown = () => (
  <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
    <path
      d="M4 1v6M1 4l3 3 3-3"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const TrashIcon = () => (
  <svg width="9" height="10" viewBox="0 0 9 10" fill="none">
    <path
      d="M7 2.5V8C7 8.276 6.776 8.5 6.5 8.5H2.5C2.224 8.5 2 8.276 2 8V2.5M1 2.5H8M3 2.5V1.5C3 1.224 3.224 1 3.5 1H5.5C5.776 1 6 1.224 6 1.5V2.5"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const SectionSection = ({
  projectSectionId,
  projectId,
}: {
  projectSectionId: string;
  projectId: string;
}) => {
  const dispatch = useAsyncDispatch();
  const deleteWithUndo = useUndoToast();
  const columnRef = useRef<HTMLDivElement>(null);
  const [isDndOver, setIsDndOver] = useState(false);
  const [isPlaceholderFocused, setIsPlaceholderFocused] = useState(false);

  const { data: section } = useAsyncSelector({
    selector: projectSectionByIdOrDefault,
    args: { id: projectSectionId },
  });

  const { data: itemsForDisplay = [] } = useAsyncSelector({
    selector: projectSectionItemsForDisplayChildren,
    args: { projectSectionId: section?.id ?? projectSectionId },
  });

  const [isShowMore, setIsShowMore] = useState(false);
  const { data: doneItemsForDisplay = [] } = useAsyncSelector({
    selector: doneProjectSectionItemsForDisplay,
    args: { projectSectionId: projectSectionId, limited: !isShowMore },
  });

  useEffect(() => {
    if (!section) return;
    invariant(columnRef.current);
    const updateDropIndicator = (args: ElementDropTargetEventBasePayload) =>
      setIsDndOver(isActiveDropTarget(args));

    return dropTargetForElements({
      element: columnRef.current,
      getData: (): DndModelData => ({
        modelId: projectSectionId,
        modelType: section.type,
        projectId: section.projectId,
      }),
      canDrop: ({ source }) =>
        canDropModelData(source.data, {
          modelId: projectSectionId,
          modelType: section.type,
          projectId: section.projectId,
        }),
      getIsSticky: () => true,
      onDragEnter: updateDropIndicator,
      onDrag: updateDropIndicator,
      onDropTargetChange: updateDropIndicator,
      onDragLeave: () => setIsDndOver(false),
      onDragStart: updateDropIndicator,
      onDrop: () => setIsDndOver(false),
    });
  }, [section, projectSectionId]);

  const visibleDoneIds = useMemo(() => {
    if (isShowMore) return doneItemsForDisplay;
    return doneItemsForDisplay.slice(0, 3);
  }, [doneItemsForDisplay, isShowMore]);

  const handleTitleClick = async () => {
    if (!section) return;
    const newTitle = await promptDialog("Section name", section.title);
    if (newTitle == null || newTitle === "") return;
    await dispatch(
      updateProjectSection({ projectSectionId, section: { title: newTitle } }),
    );
  };

  const handleAddTask = () => {
    prepareTextInputFocus();

    void (async () => {
      const task = await dispatch(
        createTaskInSection({ projectSectionId, position: "prepend" }),
      );
      captureWebAnalytics({
        name: "task_created",
        properties: { creation_method: "add_button", location: "project" },
      });
      const focusKey = buildFocusKey(task.id, "task");
      useFocusStore.getState().editByKey(focusKey);

      if (focusTaskTitleTextareaByKey(focusKey)) return;

      window.requestAnimationFrame(() => {
        focusTaskTitleTextareaByKey(focusKey);
      });
    })();
  };

  const handleDelete = () => {
    void deleteWithUndo(() =>
      dispatch(deleteProjectSections({ ids: [projectSectionId] })),
    );
  };

  if (!section) return null;

  return (
    // A section's header and cards share one panel, as columns do on desktop.
    <div className="mb-3 rounded-xl bg-column-panel p-1.5 shadow-lg">
      {/* Section header */}
      <div
        className={cn(
          "flex items-center gap-1 mb-2 px-1 rounded-md transition-all",
          {
            "ring-2 ring-accent": isDndOver || isPlaceholderFocused,
          },
        )}
      >
        <button
          type="button"
          onClick={() => void handleTitleClick()}
          className="text-xs uppercase text-subheader font-semibold flex-1 min-w-0 text-left hover:text-primary transition-colors cursor-pointer truncate py-0.5"
        >
          {section.title || <span className="opacity-40">Untitled</span>}
        </button>

        <div className="flex items-center gap-0.5 flex-shrink-0">
          <button
            type="button"
            onClick={() =>
              void dispatch(moveLeft({ projectSectionId: projectSectionId }))
            }
            className="w-5 h-5 flex items-center justify-center text-content-tinted hover:text-primary transition-colors cursor-pointer rounded"
            title="Move up"
          >
            <ArrowUp />
          </button>
          <button
            type="button"
            onClick={() =>
              void dispatch(moveRight({ projectSectionId: projectSectionId }))
            }
            className="w-5 h-5 flex items-center justify-center text-content-tinted hover:text-primary transition-colors cursor-pointer rounded"
            title="Move down"
          >
            <ArrowDown />
          </button>
          <button
            type="button"
            onClick={handleDelete}
            className="w-5 h-5 flex items-center justify-center text-content-tinted hover:text-notice transition-colors cursor-pointer rounded"
            title="Delete section"
          >
            <TrashIcon />
          </button>
        </div>
      </div>

      {/* Add task button */}
      <button
        type="button"
        onClick={handleAddTask}
        className="w-full flex items-center justify-center gap-2 text-sm text-content-tinted/60 hover:text-content-tinted py-1.5 mb-2 transition-colors group/add cursor-pointer"
      >
        <span className="w-4 h-4 rounded-full border border-current flex items-center justify-center flex-shrink-0 opacity-60 group-hover/add:opacity-100 transition-opacity">
          <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
            <path
              d="M4 1v6M1 4h6"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </span>
        <span>Add task</span>
      </button>

      <div
        ref={columnRef}
        data-focus-column
        data-column-model-id={projectSectionId}
        data-column-model-type={section.type}
        className="relative"
      >
        <div className="flex flex-col gap-2">
          {itemsForDisplay.map((displayData) => (
            <PreloadedTaskComp
              key={displayData.listItem.id}
              item={displayData.item}
              section={displayData.section}
              listItem={displayData.listItem}
              project={displayData.project}
              lastScheduleTime={displayData.lastScheduleTime}
              scheduledTime={displayData.scheduledTime}
              dailyListId={displayData.dailyList?.id}
              displayedUnderProjectId={projectId}
              hasCheclistItems={displayData.hasChecklist}
              displayLastScheduleTime
            />
          ))}
          {visibleDoneIds.map((displayData) => (
            <PreloadedTaskComp
              key={displayData.listItem.id}
              item={displayData.item}
              section={displayData.section}
              listItem={displayData.listItem}
              project={displayData.project}
              lastScheduleTime={displayData.lastScheduleTime}
              scheduledTime={displayData.scheduledTime}
              dailyListId={displayData.dailyList?.id}
              displayedUnderProjectId={projectId}
              hasCheclistItems={displayData.hasChecklist}
              displayLastScheduleTime
            />
          ))}
          {!isShowMore && doneItemsForDisplay.length > 3 && (
            <button
              onClick={() => setIsShowMore(true)}
              className="cursor-pointer text-subheader text-sm px-1"
              type="button"
            >
              Show more ({doneItemsForDisplay.length - 3})
            </button>
          )}
        </div>
        <div
          data-focus-placeholder
          data-focusable-key={buildFocusKey(
            projectSectionId,
            section.type,
            "Column",
          )}
          tabIndex={0}
          className="absolute w-0 h-0 overflow-hidden outline-none"
          onFocus={() => setIsPlaceholderFocused(true)}
          onBlur={() => setIsPlaceholderFocused(false)}
          onKeyDown={(e) => {
            const noModifiers = !(e.shiftKey || e.ctrlKey || e.metaKey);
            if (noModifiers && ["KeyO", "KeyA", "KeyI"].includes(e.code)) {
              e.preventDefault();
              handleAddTask();
            }
          }}
        />
      </div>
    </div>
  );
};

const AddSectionButton = ({ onClick }: { onClick: () => void }) => (
  <button
    type="button"
    onClick={onClick}
    className="w-full flex items-center justify-center gap-2 rounded-xl bg-column-panel shadow-lg text-sm text-content-tinted/50 hover:text-content-tinted py-2 transition-colors group/sec cursor-pointer"
  >
    <span className="w-4 h-4 rounded border border-current flex items-center justify-center flex-shrink-0 opacity-50 group-hover/sec:opacity-100 transition-opacity">
      <svg width="8" height="8" viewBox="0 0 8 8" fill="none">
        <path
          d="M4 1v6M1 4h6"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    </span>
    <span>Add section</span>
  </button>
);

export const ProjectTaskPanel = ({
  projectId,
  embedded = false,
}: {
  projectId: string;
  embedded?: boolean;
}) => {
  const dispatch = useAsyncDispatch();
  const { data: project } = useAsyncSelector({
    selector: projectByIdOrDefault,
    args: { id: projectId },
  });

  const { data: sections = [] } = useAsyncSelector({
    selector: projectSectionsByProjectId,
    args: { projectId: projectId },
  });

  const handleAddSection = async () => {
    const title = await promptDialog("Section name");
    if (!title) return;
    await dispatch(
      createProjectSection({
        sectionDraft: { projectId, title },
        position: "append",
      }),
    );
  };

  if (embedded) {
    return (
      <div data-focus-region-direction="column" className="flex flex-col">
        {sections.map((section) => (
          <SectionSection
            key={section.id}
            projectSectionId={section.id}
            projectId={projectId}
          />
        ))}
        <AddSectionButton onClick={() => void handleAddSection()} />
      </div>
    );
  }

  if (!project) return null;

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center gap-2 px-4 py-3 shrink-0">
        <span className="text-base">
          <ProjectIcon icon={project.icon} />
        </span>
        <span className="text-sm font-semibold text-content truncate">
          {project.title}
        </span>
      </div>
      <ScrollArea
        data-focus-region-direction="column"
        rootClassName="min-h-0 flex-1"
        className="px-3 pb-4"
      >
        {sections.map((section) => (
          <SectionSection
            key={section.id}
            projectSectionId={section.id}
            projectId={projectId}
          />
        ))}
        <AddSectionButton onClick={() => void handleAddSection()} />
      </ScrollArea>
    </div>
  );
};
