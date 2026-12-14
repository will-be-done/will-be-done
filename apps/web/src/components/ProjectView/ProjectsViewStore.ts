import { createJSONStorage, persist } from "zustand/middleware";
import { create } from "zustand";

type ProjectsViewSize = {
  projectsViewHeight: number;
  projectsViewHidden: boolean;

  setProjectsViewHeight: (value: number) => void;
  setProjectsViewHidden: (value: boolean) => void;
};

export const useProjectsViewSize = create<ProjectsViewSize>()(
  persist(
    (set) => ({
      projectsViewHeight: 20,
      projectsViewHidden: false,
      setProjectsViewHeight: (value: number) => {
        set({ projectsViewHeight: value });
      },
      setProjectsViewHidden: (value: boolean) => {
        set({ projectsViewHidden: value });
      },
    }),
    {
      name: "projects-view-size",
      storage: createJSONStorage(() => localStorage),
    },
  ),
);

export type ProjectViewMode = "board" | "list";

type ProjectViewModes = {
  // Only non-default modes are stored; a missing project shows the board.
  modes: Record<string, "list">;
  setProjectViewMode: (projectId: string, mode: ProjectViewMode) => void;
};

export const useProjectViewModes = create<ProjectViewModes>()(
  persist(
    (set) => ({
      modes: {},
      setProjectViewMode: (projectId, mode) => {
        set(({ modes }) => {
          const { [projectId]: _, ...rest } = modes;
          return {
            modes: mode === "list" ? { ...rest, [projectId]: mode } : rest,
          };
        });
      },
    }),
    {
      name: "project-view-modes",
      storage: createJSONStorage(() => localStorage),
    },
  ),
);

export const useProjectViewMode = (projectId: string): ProjectViewMode =>
  useProjectViewModes((state) => state.modes[projectId] ?? "board");
