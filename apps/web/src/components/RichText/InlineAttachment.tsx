import { useRef, useState } from "react";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import { attachmentIdFromUrl } from "@will-be-done/slices/common";
import { attachmentById, type Attachment } from "@will-be-done/slices/space";
import { FileText } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  formatFileSize,
  isImageAttachment,
  openAttachment,
  shortFileName,
  useAttachmentTransfers,
  useAttachmentUrl,
  useRememberImageSize,
} from "@/components/Attachments/attachmentFiles";
import { AttachmentPreview } from "@/components/Attachments/AttachmentPreview";

const MIN_IMAGE_WIDTH = 48;
// An unsized image is capped at max-h-64.
const MAX_IMAGE_HEIGHT = 256;

type PixelSize = Pick<Attachment, "width" | "height">;

// The box an image takes in a description, known before its bytes load when
// the file has a stored size.
const imageBox = (width: number | null, pixels: PixelSize | undefined) => {
  if (!pixels?.width || !pixels.height) return width ? { width } : undefined;
  return {
    width:
      width ??
      Math.min(pixels.width, (MAX_IMAGE_HEIGHT * pixels.width) / pixels.height),
    // `auto`: a loaded picture keeps its own proportions if the size is off.
    aspectRatio: `auto ${pixels.width} / ${pixels.height}`,
  };
};

// Dragging the corner handle sets the image's display width; double-clicking
// the handle returns it to its natural size.
function ResizableImage({
  url,
  name,
  width,
  pixels,
  editable,
  onResize,
  onOpen,
  onLoad,
}: {
  url: string;
  name: string;
  width: number | null;
  pixels: PixelSize | undefined;
  editable: boolean;
  onResize: (width: number | null) => void;
  onOpen: () => void;
  onLoad: (image: HTMLImageElement) => void;
}) {
  const imageRef = useRef<HTMLImageElement>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const box = imageBox(dragWidth ?? width, pixels);

  const startResize = (event: React.PointerEvent<HTMLSpanElement>) => {
    const image = imageRef.current;
    if (event.button !== 0 || !image) return;
    // Keeps ProseMirror from selecting or dragging the node instead.
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = image.getBoundingClientRect().width;
    const maxWidth = image.closest(".ProseMirror")?.clientWidth ?? Infinity;
    let next = Math.round(startWidth);
    const move = (moveEvent: PointerEvent) => {
      next = Math.round(
        Math.min(
          maxWidth,
          Math.max(MIN_IMAGE_WIDTH, startWidth + moveEvent.clientX - startX),
        ),
      );
      setDragWidth(next);
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      setDragWidth(null);
      if (next !== Math.round(startWidth)) onResize(next);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };

  return (
    <span className="group/image relative inline-block max-w-full align-bottom">
      <img
        ref={imageRef}
        src={url}
        alt={name}
        draggable={false}
        style={box}
        className={cn(
          "block max-w-full cursor-zoom-in rounded",
          !box && "max-h-64",
        )}
        onClick={onOpen}
        onLoad={(event) => onLoad(event.currentTarget)}
      />
      {editable && (
        <span
          role="separator"
          aria-label={`Resize ${name}`}
          title="Drag to resize, double-click to reset"
          data-testid="image-resize-handle"
          draggable={false}
          onPointerDown={startResize}
          onDragStart={(event) => event.preventDefault()}
          onDoubleClick={(event) => {
            event.stopPropagation();
            onResize(null);
          }}
          className={cn(
            "absolute right-1 bottom-1 h-3 w-3 cursor-nwse-resize touch-none rounded-sm border border-white/80 bg-accent shadow transition-opacity",
            dragWidth === null &&
              "opacity-0 group-hover/image:opacity-100 focus-visible:opacity-100",
          )}
        />
      )}
    </span>
  );
}

// One inline file reference, shared by the editor and RichTextView so a title
// looks the same while it is being edited. Titles show every file as a chip.
export function InlineAttachment({
  src,
  alt,
  width,
  compact,
  onResize,
}: {
  src: unknown;
  alt: unknown;
  width: unknown;
  compact: boolean;
  // Editable when given.
  onResize?: (width: number | null) => void;
}) {
  const id = attachmentIdFromUrl(src);
  const transfers = useAttachmentTransfers();
  const { data: attachment } = useAsyncSelector({
    selector: attachmentById,
    args: { id: id ?? "" },
    enabled: !!id,
    defaultValue: undefined,
  });
  const image = attachment && isImageAttachment(attachment.mimeType);
  const url = useAttachmentUrl(image ? id : undefined);
  const name = attachment?.name ?? String(alt ?? "File");
  const [previewing, setPreviewing] = useState(false);
  const rememberSize = useRememberImageSize();
  const placeholder = imageBox(Number(width) || null, attachment);

  return (
    <>
      {image && !compact ? (
        url ? (
          <ResizableImage
            url={url}
            name={name}
            width={Number(width) || null}
            pixels={attachment}
            editable={!!onResize}
            onResize={(next) => onResize?.(next)}
            onOpen={() => setPreviewing(true)}
            onLoad={(image) => rememberSize(attachment, image)}
          />
        ) : (
          <span
            role="img"
            aria-label={name}
            style={placeholder}
            className={cn(
              "inline-block max-w-full rounded bg-white/10 align-bottom",
              !placeholder?.aspectRatio && "h-32",
              !placeholder && "w-48",
            )}
          />
        )
      ) : (
        <button
          type="button"
          contentEditable={false}
          data-rich-text-atom
          title={attachment ? name : undefined}
          aria-label={attachment ? name : "Deleted file"}
          disabled={!attachment}
          onClick={() => {
            if (image) setPreviewing(true);
            else if (attachment) void openAttachment(transfers, attachment);
          }}
          className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md border border-task-panel-ring/30 bg-task-panel-hover/60 px-1.5 py-px align-bottom text-xs font-normal text-content-tinted hover:text-content disabled:cursor-default"
        >
          {url ? (
            <img
              src={url}
              alt=""
              draggable={false}
              className="h-4 w-4 shrink-0 rounded-sm object-cover"
            />
          ) : image ? (
            <span className="h-4 w-4 shrink-0 rounded-sm bg-white/10" />
          ) : (
            <FileText className="h-3 w-3 shrink-0" />
          )}
          <span className="truncate">
            {attachment ? shortFileName(name) : "Deleted file"}
          </span>
          {attachment && (
            <span className="shrink-0 text-[10px] opacity-70">
              {formatFileSize(attachment.size)}
            </span>
          )}
        </button>
      )}
      {previewing && attachment && (
        <AttachmentPreview
          attachment={attachment}
          onClose={() => setPreviewing(false)}
        />
      )}
    </>
  );
}
