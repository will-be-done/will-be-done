import { useAsyncDispatch } from "@will-be-done/hyperdb/react";
import { createProject, createProjectFolder } from "@will-be-done/slices/space";
import { promptDialog } from "@/components/ui/prompt-dialog-service";
import { useSidebar } from "@/components/ui/sidebar.tsx";
import { useOpenProject } from "@/hooks/useOpenProject.ts";

export function useCreateProjectInTree() {
  const dispatch = useAsyncDispatch();
  const openProject = useOpenProject();
  const { isMobile, setOpenMobile } = useSidebar();

  return async (parentId: string | null = null) => {
    const title = await promptDialog("Enter project title");
    if (!title) return undefined;
    const project = await dispatch(
      createProject({ project: { title, parentId }, position: "prepend" }),
    );
    openProject(project.id);
    if (isMobile) setOpenMobile(false);
    return project;
  };
}

export function useCreateFolderInTree() {
  const dispatch = useAsyncDispatch();
  return async (parentId: string | null = null) => {
    const title = await promptDialog("Enter folder title");
    if (!title) return undefined;
    return dispatch(
      createProjectFolder({ folder: { title, parentId }, position: "first" }),
    );
  };
}
