import { useAsyncDispatch } from "@will-be-done/hyperdb/react";
import {
  projectBackgroundParentId,
  updateProject,
  type Project,
} from "@will-be-done/slices/space";
import { BackgroundPicker } from "@/components/Background/Background.tsx";
import { type Background } from "@/components/Background/useBackground.ts";
import { ProjectColorPicker } from "./ProjectColorPicker.tsx";

export const ProjectAppearance = ({
  project,
  background,
}: {
  project: Project;
  background: Background | undefined;
}) => {
  const dispatch = useAsyncDispatch();

  return (
    <div className="flex w-[296px] flex-col gap-3">
      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium text-content-tinted">
          Task color
        </span>
        <ProjectColorPicker
          color={project.color}
          onChange={(color) => {
            void dispatch(
              updateProject({ id: project.id, project: { color } }),
            );
          }}
        />
      </div>
      <BackgroundPicker
        parentId={projectBackgroundParentId(project.id)}
        current={background}
      />
    </div>
  );
};
