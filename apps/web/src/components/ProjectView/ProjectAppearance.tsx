import { useRef } from "react";
import {
  useAsyncDispatch,
  useAsyncSelector,
} from "@will-be-done/hyperdb/react";
import {
  projectBackground,
  setProjectBackground,
  updateProject,
  type Project,
} from "@will-be-done/slices/space";
import { ImagePlus, Trash2 } from "lucide-react";
import {
  addAttachmentFiles,
  useAttachmentTransfers,
  useAttachmentUrl,
} from "@/components/Attachments/attachmentFiles";
import { AttachmentThumb } from "@/components/Attachments/AttachmentThumb";
import { ProjectColorPicker } from "./ProjectColorPicker.tsx";

const actionClass =
  "flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs text-content-tinted transition-colors hover:bg-white/10 hover:text-content";

export const ProjectAppearance = ({ project }: { project: Project }) => {
  const dispatch = useAsyncDispatch();
  const transfers = useAttachmentTransfers();
  const inputRef = useRef<HTMLInputElement>(null);
  const { data: background } = useAsyncSelector({
    selector: projectBackground,
    args: { projectId: project.id },
  });

  const upload = async (file: File) => {
    const [attachment] = await addAttachmentFiles(transfers, [file]);
    if (!attachment) return;
    await dispatch(
      setProjectBackground({
        projectId: project.id,
        attachmentId: attachment.id,
      }),
    );
  };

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
      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium text-content-tinted">
          Background
        </span>
        {background && (
          <AttachmentThumb
            attachment={background}
            className="aspect-[16/9] h-auto w-full rounded-md"
          />
        )}
        <div className="flex items-center gap-1">
          <button
            type="button"
            className={actionClass}
            onClick={() => inputRef.current?.click()}
          >
            <ImagePlus className="size-3.5" />
            {background ? "Replace image" : "Upload image"}
          </button>
          {background && (
            <button
              type="button"
              className={actionClass}
              onClick={() =>
                void dispatch(
                  setProjectBackground({
                    projectId: project.id,
                    attachmentId: null,
                  }),
                )
              }
            >
              <Trash2 className="size-3.5" />
              Remove
            </button>
          )}
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          aria-label="Upload background image"
          className="hidden"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void upload(file);
          }}
        />
      </div>
    </div>
  );
};

// Covers its positioned parent, behind the content, dimmed so cards stay
// legible on any image.
export const ProjectBackground = ({ projectId }: { projectId: string }) => {
  const { data: background } = useAsyncSelector({
    selector: projectBackground,
    args: { projectId },
  });
  const url = useAttachmentUrl(background?.id);
  if (!url) return null;

  return (
    <div
      aria-hidden
      data-testid="project-background"
      className="pointer-events-none absolute inset-0 -z-10 bg-cover bg-center"
      style={{ backgroundImage: `url("${url}")` }}
    >
      <div className="absolute inset-0 bg-black/45" />
    </div>
  );
};
