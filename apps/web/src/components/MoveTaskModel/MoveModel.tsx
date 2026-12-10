import {
  Description,
  Dialog,
  DialogPanel,
  DialogTitle,
} from "@headlessui/react";

import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { useUnmount } from "../../utils";
import { parseColumnKey, useFocusStore } from "@/store/focusSlice.ts";
import { getDOMSiblings } from "@/components/Focus/domNavigation.ts";
import { hasMultiSelection } from "@/components/Selection/useSelectionActions";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import {
  projectsInTreeOrder,
  taskTemplateType,
  noteType,
  taskType,
} from "@will-be-done/slices/space";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Search } from "lucide-react";

export const MoveModal = ({
  setIsOpen,
  handleMove,
  exceptProjectId,
  keepsFocus = false,
}: {
  setIsOpen: (val: boolean) => void;
  handleMove: (projectId: string) => void;
  exceptProjectId?: string;
  // The moved item stays where it is shown, as on a mindmap.
  keepsFocus?: boolean;
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const { data: allProjects = [] } = useAsyncSelector({
    selector: projectsInTreeOrder,
    args: {},
  });

  const projects = useMemo(() => {
    const query = searchQuery.toLowerCase();
    return allProjects
      .filter(({ project }) => project.id !== exceptProjectId)
      .filter(({ project, path }) =>
        [...path, project.title].join(" / ").toLowerCase().includes(query),
      )
      .map(({ project, path }) => ({ ...project, path }));
  }, [allProjects, searchQuery, exceptProjectId]);

  const updateSearchQuery = useCallback((data: string) => {
    setSelectedIndex(0);
    setSearchQuery(data);
  }, []);

  const moveToProject = (projectId: string) => {
    const { focusItemKey } = useFocusStore.getState();
    const focusedType = focusItemKey ? parseColumnKey(focusItemKey).type : null;
    // Project items disappear when moved; daily and stash entries stay in place.
    // A selection moves its own focus out of the moved items.
    const isProjectItem =
      !keepsFocus &&
      !hasMultiSelection() &&
      (focusedType === taskType ||
        focusedType === taskTemplateType ||
        focusedType === noteType);
    const [previousKey, nextKey] =
      isProjectItem && focusItemKey
        ? getDOMSiblings(focusItemKey)
        : [null, null];

    setIsOpen(false);
    handleMove(projectId);

    if (isProjectItem) {
      const nextFocusKey = nextKey ?? previousKey;
      if (nextFocusKey) {
        useFocusStore.getState().focusByKey(nextFocusKey);
      } else {
        useFocusStore.getState().resetFocus();
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || (e.ctrlKey && e.code === "KeyJ")) {
      e.preventDefault();
      setSelectedIndex((prev) =>
        prev < projects.length - 1 ? prev + 1 : prev,
      );
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.code === "KeyK")) {
      e.preventDefault();
      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : prev));
    } else if (e.key === "Enter" && projects[selectedIndex]) {
      e.preventDefault();
      moveToProject(projects[selectedIndex].id);
    }
  };

  useEffect(() => {
    useFocusStore.getState().disableFocus();

    inputRef.current?.focus();
  }, []);

  useUnmount(() => {
    useFocusStore.getState().enableFocus();
  });

  return (
    <Dialog
      static
      className="relative z-[10000]"
      open
      onClose={() => setIsOpen(false)}
      onKeyDown={handleKeyDown}
    >
      <div
        aria-hidden
        className="fixed inset-0 z-[10000] bg-black/60 backdrop-blur-sm"
      />
      <div className="fixed inset-0 z-[10000] flex items-start justify-center p-4 pt-[12vh]">
        <DialogPanel className="flex max-h-[min(70vh,560px)] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-dialog-border bg-dialog-bg shadow-[0_32px_90px_rgba(0,0,0,0.8)]">
          <DialogTitle className="sr-only">Choose project</DialogTitle>
          <div className="flex items-center gap-3 px-4">
            <Search className="size-4 shrink-0 text-content-tinted" />
            <input
              ref={inputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => updateSearchQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Search projects..."
              className="h-13 w-full bg-transparent text-[15px] text-content outline-none placeholder:text-content-tinted/60"
              autoFocus
            />
          </div>
          <ScrollArea rootClassName="min-h-0 flex-1 border-t border-white/10">
            <Description className="grid gap-0.5 p-1.5" as="div">
              {projects.map((pr, index) => (
                <button
                  key={pr.id}
                  type="button"
                  data-selected={index === selectedIndex}
                  onPointerMove={() => setSelectedIndex(index)}
                  className="cursor-pointer rounded-lg px-3 py-2 text-left text-sm text-calendar-day data-[selected=true]:bg-panel-tinted data-[selected=true]:text-content"
                  onClick={() => moveToProject(pr.id)}
                >
                  {pr.path.length > 0 && (
                    <span className="text-content-tinted/60">
                      {pr.path.join(" / ")} /{" "}
                    </span>
                  )}
                  {pr.title}
                </button>
              ))}
            </Description>
          </ScrollArea>
        </DialogPanel>
      </div>
    </Dialog>
  );
};
